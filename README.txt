smnskClip: свой сервер (загрузка по ссылке, распознавание речи, автопилот)

ЗАПУСК НА RENDER
1. Залей эту папку в ЗАКРЫТЫЙ репозиторий на GitHub.
2. Render -> New -> Web Service -> выбери репозиторий (Render увидит Dockerfile).
3. Памяти нужно минимум 2 ГБ, если включены субтитры.

АВТОПИЛОТ
1. В config.json впиши каналы. Для Twitch: https://www.twitch.tv/ИМЯ/videos?filter=archives
   Для YouTube: https://www.youtube.com/@ИМЯ/streams
2. В Render -> Environment добавь:
     AUTO=1
     TG_TOKEN=токен бота от @BotFather
     TG_CHAT=твой chat id (сначала напиши боту любое сообщение)
     DATA_DIR=/var/data   (и подключи диск с этим путём, чтобы не было повторов)
3. Раз в 30 минут сервер проверяет каналы. Новая запись -> клипы приходят тебе в Telegram.

Совет: сначала получай клипы в личку и проверяй. Потом можно указать в TG_CHAT свой канал.

YOUTUBE (по желанию)
Добавь "youtube" в publish и переменные YT_CLIENT_ID, YT_CLIENT_SECRET, YT_REFRESH_TOKEN
(Google Cloud -> YouTube Data API v3 -> OAuth). Пока приложение не проверено Google,
ролики загружаются только как закрытые, открывать их придётся вручную.

TikTok и Instagram: автопубликации нет, клип из Telegram выкладывается руками.

ПРАВА
Выкладывай чужие стримы только с разрешения стримера, иначе ролики удалят,
а канал могут заблокировать.

Локально: нужны node 22, ffmpeg, yt-dlp, faster-whisper.
  node server.js          сайт на http://localhost:3000
  node auto.js --once     один проход автопилота
