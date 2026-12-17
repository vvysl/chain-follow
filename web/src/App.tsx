import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type Me } from "./api";
import { Feed } from "./pages/Feed";
import { Login } from "./pages/Login";
import { Settings } from "./pages/Settings";
import { TokenPage } from "./pages/Token";
import { Wallets } from "./pages/Wallets";

// Новые разделы добавляются в этот список: страница + пункт меню, остальное не трогаем.
const PAGES = [
  { id: "feed", title: "Лента" },
  { id: "wallets", title: "Кошельки" },
  { id: "token", title: "Токен" },
  { id: "settings", title: "Настройки" },
] as const;
type PageId = (typeof PAGES)[number]["id"];

function parseHash(): { page: PageId; arg: string } {
  const [, page = "", arg = ""] = location.hash.split("/");
  return { page: PAGES.some((p) => p.id === page) ? (page as PageId) : "feed", arg };
}

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined); // undefined — ещё грузим, null — не вошёл
  const [route, setRoute] = useState(parseHash);

  const load = useCallback(async () => {
    try {
      setMe(await api<Me>("/api/me"));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setMe(null);
      else setMe(null);
    }
  }, []);

  useEffect(() => void load(), [load]);
  useEffect(() => {
    const on = () => setRoute(parseHash());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);

  if (me === undefined) return <div className="center muted">Загрузка…</div>;
  if (me === null) return <Login onDone={load} />;

  const logout = async () => {
    await api("/api/logout", { method: "POST", body: {} }).catch(() => {});
    setMe(null);
  };

  return (
    <div className="shell">
      <header className="top">
        <a className="brand" href="#/feed"><span className="logo" />Wallet Intel</a>
        <nav>
          {PAGES.map((p) => (
            <a key={p.id} href={`#/${p.id}`} className={route.page === p.id ? "on" : ""}>{p.title}</a>
          ))}
        </nav>
        <button className="ghost" onClick={logout}>Выйти</button>
      </header>
      {!me.botActive && (
        <div className="banner">Бот заблокирован: уведомления в Telegram не приходят. Открой бота и нажми Start.</div>
      )}
      <main>
        {route.page === "feed" && <Feed me={me} />}
        {route.page === "wallets" && <Wallets me={me} />}
        {route.page === "token" && <TokenPage key={route.arg} initial={route.arg} />}
        {route.page === "settings" && <Settings me={me} onChange={load} />}
      </main>
      <footer>
        Данные из блокчейна, а не советы. Решения и ответственность за сделки — на тебе.
      </footer>
    </div>
  );
}
