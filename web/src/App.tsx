import { useCallback, useEffect, useState } from "react";
import { useBrowserAlerts } from "./alerts";
import { api, type Me } from "./api";
import { Explore } from "./pages/Explore";
import { Feed } from "./pages/Feed";
import { IdeaPage } from "./pages/Idea";
import { Settings } from "./pages/Settings";
import { Wallets } from "./pages/Wallets";

// Новые разделы добавляются в этот список: страница + пункт меню, остальное не трогаем.
// Главный экран — проверка идеи; кошельки помогают ей фактами.
const PAGES = [
  { id: "check", title: "Check idea" },
  { id: "feed", title: "Feed" },
  { id: "explore", title: "Explore" },
  { id: "wallets", title: "Wallets" },
  { id: "settings", title: "Settings" },
] as const;
type PageId = (typeof PAGES)[number]["id"];

function parseHash(): { page: PageId; args: string[] } {
  const [, page = "", ...args] = location.hash.split("/");
  // старый адрес #/token/<адрес> ведёт в проверку идеи
  if (page === "token") return { page: "check", args: ["", args[0] ?? ""] };
  return { page: PAGES.some((p) => p.id === page) ? (page as PageId) : "check", args };
}

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined); // undefined — ещё грузим, null — сервис недоступен
  const [error, setError] = useState("");
  const [route, setRoute] = useState(parseHash);
  const alerts = useBrowserAlerts();

  // Первый же запрос выдаёт браузеру анонимную сессию: регистрации нет.
  const load = useCallback(async () => {
    try {
      setMe(await api<Me>("/api/me"));
      setError("");
    } catch (e) {
      setError((e as Error).message);
      setMe(null);
    }
  }, []);

  useEffect(() => void load(), [load]);
  useEffect(() => {
    const on = () => setRoute(parseHash());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);

  if (me === undefined) return <div className="center muted">Loading…</div>;
  if (me === null) {
    return (
      <div className="hero">
        <h1>Chain Follow</h1>
        <p className="error">{error || "The service is unavailable."}</p>
        <button className="btn" onClick={load}>Try again</button>
      </div>
    );
  }

  const reset = () => {
    setMe(undefined);
    location.hash = "#/check";
    void load();
  };

  return (
    <div className="shell">
      <header className="top">
        <a className="brand" href="#/check"><span className="logo" />Chain Follow</a>
        <nav>
          {PAGES.map((p) => (
            <a key={p.id} href={`#/${p.id}`} className={route.page === p.id ? "on" : ""}>{p.title}</a>
          ))}
        </nav>
      </header>
      <main>
        {route.page === "check" && <IdeaPage key={`${route.args[0] ?? ""}/${route.args[1] ?? ""}`} args={route.args} ai={me?.ai ?? false} />}
        {route.page === "feed" && <Feed me={me} />}
        {route.page === "explore" && <Explore me={me} />}
        {route.page === "wallets" && <Wallets me={me} />}
        {route.page === "settings" && <Settings me={me} alerts={alerts} onReset={reset} />}
      </main>
      <footer>
        Data from the blockchain, not financial advice. Decisions and their results are yours.
      </footer>
    </div>
  );
}
