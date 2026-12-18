# Сервер на Windows-ПК (сайт через Cloudflare Tunnel)

Схема: `chainfollow.com` (Vercel: лендинг) → запросы `/app/*` и `/api/*` идут на `api.chainfollow.com` → Cloudflare Tunnel → этот ПК.
Слежка, сайт и туннель работают на одном ПК: у них общая база `data/bot.db`. Пока ПК выключен или без интернета, приложение недоступно, лендинг работает.

## Один раз
1. Обнови код: `git pull`, затем `npm install`.
2. Файл `.env` (рядом с `package.json`):
   ```
   BOT_TOKEN=<токен бота; без него работает только сайт>
   WEB_PUBLIC_URL=https://chainfollow.com
   WEB_TRUST_PROXY=1
   ```
   Остальное оставь как есть: сайт слушает только `127.0.0.1:3000`, снаружи его видит только туннель.
3. Установи туннель (в PowerShell): `winget install --id Cloudflare.cloudflared`, затем **открой новое окно PowerShell**.
4. Войди в Cloudflare: `cloudflared tunnel login` → откроется браузер → выбери `chainfollow.com` и разреши. Пароли вводишь только сам.
5. Создай туннель и привяжи адрес:
   ```
   cloudflared tunnel create chain-follow
   cloudflared tunnel route dns chain-follow api.chainfollow.com
   ```
   Команда `create` напечатает путь к файлу `<id>.json` (внутри секрет, никому не показывай и не коммить) и `id` туннеля.
6. Создай файл `%USERPROFILE%\.cloudflared\config.yml`, подставив `id` и свой путь:
   ```
   tunnel: chain-follow
   credentials-file: C:\Users\<ИМЯ>\.cloudflared\<id>.json
   ingress:
     - hostname: api.chainfollow.com
       service: http://127.0.0.1:3000
     - service: http_status:404
   ```

## Запуск
Двойной клик по `start-all.bat`: откроются три окна (слежка и бот, сайт, туннель), каждое перезапускается при сбое.
Чтобы всё запускалось при входе в Windows, положи ярлык на `start-all.bat` в папку `shell:startup` (Win+R). Режим сна ПК лучше отключить.
Проверка: `https://api.chainfollow.com/api/health` должен вернуть `{"ok":true}`.

Deploy trigger: Vercel Git connected 2026-12-18.
