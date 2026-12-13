// Слежка за кошельками в одной сети: живой поток переводов + догонка пропущенного после обрыва.
import WebSocket from "ws";
import type { Chain } from "./chains.js";
import { db, saveTrade } from "./db.js";
import { hex, pad, rpc, unpad } from "./rpc.js";
import { parseTx, TRANSFER } from "./trade.js";

const LIST = 500;                 // кошельков в одной подписке
const SILENCE_MS = 60_000;        // блоков нет дольше — соединение мёртвое
const MAX_CATCHUP_MS = 3_600_000; // после долгого простоя догоняем только последний час
const BUSY_TX_PER_MIN = 30;       // чаще — это биржа или контракт, а не трейдер
const ATTEMPTS = 6;
const MARGIN_S = 150;             // отметка отстаёт на время всех повторов разбора: сбой посреди них ничего не теряет

type Log = { blockNumber: string; transactionHash: string; topics: string[]; removed?: boolean };
type Job = { tx: string; wallet: string; attempt: number };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const chunks = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

export class Watcher {
  readonly stats = { trades: 0, failed: 0, reconnects: 0 };
  private ws?: WebSocket;
  private wallets = new Set<string>();
  private head = 0;
  private lastMessage = 0;
  private backoff = 1000;
  private nextId = 10;
  private subs: string[] = [];              // действующие подписки на кошельки
  private pending = new Map<number, number>(); // запрос → поколение подписок
  private generation = 0;
  private seen = new Map<string, number>();
  private queue: Job[] = [];
  private running = 0;
  private catching = false;
  private gap = true;                       // есть непрочитанный отрезок: отметку двигать нельзя
  private connection = 0;
  private blockS: number;
  private rate = new Map<string, number[]>();

  constructor(private chain: Chain, private onBusy: (wallet: string, chain: Chain) => void) {
    this.blockS = chain.blockS;
  }

  start(wallets: string[]) {
    this.wallets = new Set(wallets);
    this.connect();
    setInterval(() => {
      if (this.ws && Date.now() - this.lastMessage > SILENCE_MS) this.ws.terminate();
      const old = Date.now() - 2 * MAX_CATCHUP_MS;
      for (const [k, at] of this.seen) if (at < old) this.seen.delete(k);
    }, 15_000);
  }

  setWallets(wallets: string[]) {
    this.wallets = new Set(wallets);
    if (this.ws?.readyState === WebSocket.OPEN) this.subscribe();
  }

  private send(method: string, params: unknown[]) {
    const id = this.nextId++;
    this.ws!.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    return id;
  }

  private connect() {
    const ws = (this.ws = new WebSocket(this.chain.ws, { handshakeTimeout: 15_000 }));
    this.lastMessage = Date.now();
    ws.on("open", () => {
      this.backoff = 1000;
      this.subs = [];
      this.pending.clear();
      this.gap = true;
      this.connection++;
      this.send("eth_subscribe", ["newHeads"]);
      this.subscribe();
      void this.catchUp();
    });
    ws.on("message", (d) => {
      this.lastMessage = Date.now();
      try {
        this.onMessage(JSON.parse(d.toString()));
      } catch (e) {
        console.error(`[${this.chain.id}] разбор сообщения:`, (e as Error).message);
      }
    });
    ws.on("error", (e) => console.error(`[${this.chain.id}] соединение:`, e.message));
    ws.on("close", () => {
      this.stats.reconnects++;
      setTimeout(() => this.connect(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 30_000);
    });
  }

  // Сначала новые подписки, потом отмена старых — чтобы при добавлении кошелька ничего не пропустить.
  private subscribe() {
    const generation = ++this.generation;
    const old = this.subs;
    this.subs = [];
    for (const part of chunks([...this.wallets].map(pad), LIST)) {
      for (const topics of [[TRANSFER, part], [TRANSFER, null, part]]) {
        this.pending.set(this.send("eth_subscribe", ["logs", { topics }]), generation);
      }
    }
    setTimeout(() => {
      if (this.ws?.readyState === WebSocket.OPEN) for (const id of old) this.send("eth_unsubscribe", [id]);
    }, 3000);
  }

  private onMessage(m: any) {
    if (this.pending.has(m.id)) {
      const generation = this.pending.get(m.id)!;
      this.pending.delete(m.id);
      if (m.error) {
        console.error(`[${this.chain.id}] подписка не принята:`, m.error.message);
        this.ws!.terminate(); // без подписки молча пропускали бы сделки: переподключаемся
      } else if (generation === this.generation) this.subs.push(m.result);
      else this.send("eth_unsubscribe", [m.result]); // список уже сменился
      return;
    }
    const r = m.params?.result;
    if (!r) return;
    if (r.topics) this.onLog(r);
    else if (r.number) this.onHead(Number(r.number));
  }

  private lastSaved = 0;
  private onHead(n: number) {
    this.head = Math.max(this.head, n);
    if (this.gap || Date.now() - this.lastSaved < 5000) return;
    this.lastSaved = Date.now();
    this.saveCursor(this.head - Math.ceil(MARGIN_S / this.blockS));
  }

  private saveCursor(block: number) {
    db.prepare("INSERT OR REPLACE INTO cursors VALUES (?, ?, ?)").run(this.chain.id, block, Date.now());
  }

  private onLog(l: Log) {
    if (l.removed || l.topics.length !== 3) return;
    for (const w of new Set([unpad(l.topics[1]!), unpad(l.topics[2]!)])) {
      if (!this.wallets.has(w)) continue;
      const key = `${l.transactionHash}:${w}`;
      if (this.seen.has(key)) continue;
      this.seen.set(key, Date.now());
      if (this.tooBusy(w, Number(l.blockNumber))) continue;
      // Блоку нужно время закрыться, иначе узел ещё не знает балансов.
      setTimeout(() => this.enqueue({ tx: l.transactionHash, wallet: w, attempt: 1 }), 3000);
    }
  }

  // Частоту считаем по блокам: при догонке операции за час приходят разом.
  private tooBusy(w: string, block: number) {
    const recent = (this.rate.get(w) ?? []).filter((b) => Math.abs(block - b) * this.blockS < 60);
    recent.push(block);
    this.rate.set(w, recent);
    if (recent.length <= BUSY_TX_PER_MIN) return false;
    this.rate.delete(w);
    this.wallets.delete(w);
    this.onBusy(w, this.chain);
    return true;
  }

  private enqueue(job: Job) {
    this.queue.push(job);
    while (this.running < 3 && this.queue.length) {
      const next = this.queue.shift()!;
      this.running++;
      void this.process(next).finally(() => {
        this.running--;
        if (this.queue.length) this.enqueue(this.queue.shift()!);
      });
    }
  }

  private async process(job: Job) {
    try {
      const r = await parseTx(this.chain, job.tx, job.wallet);
      if (r.kind === "trade" && saveTrade(r.trade)) this.stats.trades++;
    } catch (e) {
      if (job.attempt < ATTEMPTS) {
        setTimeout(() => this.enqueue({ ...job, attempt: job.attempt + 1 }), 2000 * 2 ** job.attempt);
        return;
      }
      this.stats.failed++;
      console.error(`[${this.chain.id}] не разобрал ${job.tx}:`, (e as Error).message);
    }
  }

  // События с последней сохранённой отметки до текущего блока.
  private async catchUp() {
    if (this.catching) return;
    const cursor = db.prepare("SELECT block, at FROM cursors WHERE chain = ?").get(this.chain.id) as
      | { block: number; at: number }
      | undefined;
    if (!cursor || !this.wallets.size) {
      this.gap = false;
      return;
    }
    this.catching = true;
    const connection = this.connection;
    let ok = false;
    try {
      const [latest] = await rpc(this.chain, [["eth_blockNumber", []]]);
      const head = Number(latest);
      const [b, a] = await rpc(this.chain, [
        ["eth_getBlockByNumber", [hex(head - 5), false]],
        ["eth_getBlockByNumber", [hex(head - 105), false]],
      ]);
      this.blockS = Math.max((Number(b.timestamp) - Number(a.timestamp)) / 100, 0.05); // сети меняют скорость блоков
      const lookback = Math.ceil(MAX_CATCHUP_MS / 1000 / this.blockS);
      let from = Math.max(cursor.block - 2, head - lookback);
      if (from > cursor.block) console.log(`[${this.chain.id}] простой дольше часа: более старые сделки пропущены`);
      const lists = chunks([...this.wallets].map(pad), LIST);
      for (; from <= head; from += this.chain.logsRange) {
        const range = { fromBlock: hex(from), toBlock: hex(Math.min(from + this.chain.logsRange - 1, head)) };
        for (const part of lists) {
          for (const topics of [[TRANSFER, part], [TRANSFER, null, part]]) {
            for (const l of await this.pastLogs({ ...range, topics })) this.onLog(l);
            await sleep(300); // бесплатный узел: не частим
          }
        }
      }
      ok = true;
    } catch (e) {
      console.error(`[${this.chain.id}] догонка не удалась, повторю через минуту:`, (e as Error).message);
    }
    this.catching = false;
    if (!ok) setTimeout(() => void this.catchUp(), 60_000);
    else if (connection !== this.connection) void this.catchUp(); // пока догоняли, соединение рвалось ещё раз
    else this.gap = false;
  }

  private async pastLogs(filter: object): Promise<Log[]> {
    for (let i = 1; ; i++) {
      try {
        const [logs] = await rpc(this.chain, [["eth_getLogs", [filter]]], false, this.chain.logs);
        return logs as Log[];
      } catch (e) {
        if (i === 4) throw e;
        await sleep(1500 * 2 ** i);
      }
    }
  }
}
