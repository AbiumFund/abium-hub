# Abium Hub

Сайт сообщества Abium: форум, мессенджер, рейтинг, кошелёк ABM и тикеты разработки.
Боевая версия — [abiumhub.ru](https://abiumhub.ru).

Этот репозиторий — открытая копия кода для разработчиков: форкните его, сделайте доработку или исправление и пришлите pull request.
Секретов здесь нет: ключи, пароли, база данных и настройки сервера хранятся только на сервере.

*English: community site for the Abium network (forum, messenger, ABM wallet, dev tickets). Fork it, run it locally, open a pull request. No secrets are stored in this repo.*

## Что внутри

| Папка | Что там |
| --- | --- |
| `src/` | сервер: Express 5, маршруты (`routes/`), бизнес-логика (`services/`), схема БД (`db/schema.sql`), переводы (`i18n/`) |
| `views/` | шаблоны EJS: страницы и общие части |
| `public/` | стили, клиентские скрипты, картинки, эмодзи |
| `test/` | тесты (`node --test`) |
| `scripts/` | сборка, создание админа, начальные темы |
| `abium-node/` | нода сети Abium (PoA EVM, chain id 7177) |
| `contracts/` | смарт-контракты ABM, WABM, AbiumVault и др. (Hardhat) |

База — SQLite через встроенный `node:sqlite`, без внешних сервисов.

## Запуск локально

Нужен Node.js 24 или новее.

```bash
git clone https://github.com/<ваш-логин>/abium-hub.git
cd abium-hub
npm install
cp .env.example .env    # поменяйте APP_SECRET на случайную строку
npm run build
npm run dev             # http://localhost:3100
```

Первый администратор и стартовые темы:

```bash
npm run admin:create -- admin admin@example.test
npm run seed -- admin
```

Письма (подтверждение почты, сброс пароля) без SMTP не отправляются, а сохраняются в `data/outbox` — их видно в админке → «Почта».

## Тесты

```bash
npm test
```

Тесты поднимают приложение с базой в памяти, ничего настраивать не нужно.
Сейчас 4 старых теста падают («регистрация», «форум», «кошелёк», «роли»): их починка — хорошая первая задача.

## Как предложить изменение

Подробно — в [CONTRIBUTING.md](CONTRIBUTING.md). Коротко:

1. Форк → ветка `fix/…` или `feat/…`.
2. Изменения + тест, `npm test` и `npm run build` без новых ошибок.
3. Pull request с описанием: что сделано и как проверить.

Нашли ошибку или есть идея — откройте issue по шаблону. Тикеты сайта (DEV-N) ведутся на самом сайте, в issue можно сослаться на номер.

## Безопасность

Об уязвимостях не пишите в открытые issue — сообщите команде через раздел «Поддержка» на сайте.
Никогда не коммитьте `.env`, базы `*.db`, ключи `*.key` и `keystore.json` — они уже в `.gitignore`.

## Лицензия

Код открыт для изучения и доработок через pull request. Условия использования в других проектах — по согласованию с командой Abium.
