require('dotenv').config();
const express = require('express');
const TelegramBot = require('node-telegram-bot-api');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');

// ─── Config ───
let config = { botToken: '', adminId: '', channelId: '', adminIds: [], port: 3456 };
const configPath = path.join(__dirname, 'config.json');
if (fs.existsSync(configPath)) {
  try { config = { ...config, ...JSON.parse(fs.readFileSync(configPath, 'utf-8')) }; } catch {}
}

function saveConfig() {
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8');
}

const PORT = process.env.PORT || config.port;
const BOT_TOKEN = process.env.BOT_TOKEN || config.botToken || '';
const ADMIN_ID = (process.env.ADMIN_ID || config.adminId || '').toString();

// Ensure directories exist
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

const app = express();
app.use(cors());
app.use(express.json());

// Serve frontend (parent dir = project root)
const frontendPath = path.resolve(__dirname, '..');
app.use(express.static(frontendPath));
app.use('/uploads', express.static(uploadsDir));

// ─── Multer ───
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname) || '.jpg';
    cb(null, Date.now() + '-' + uuidv4().slice(0, 8) + ext);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Only images allowed'));
  }
});

// ─── News storage ───
const NEWS_FILE = path.join(__dirname, 'news.json');

function loadNews() {
  try {
    if (!fs.existsSync(NEWS_FILE)) return [];
    return JSON.parse(fs.readFileSync(NEWS_FILE, 'utf-8'));
  } catch { return []; }
}

function saveNews(news) {
  fs.writeFileSync(NEWS_FILE, JSON.stringify(news, null, 2), 'utf-8');
}

// ─── Telegram Bot ───
let bot = null;
let authorizedIds = [];

function saveAdmins() {
  config.adminIds = authorizedIds;
  saveConfig();
}

function startBot(token) {
  bot = new TelegramBot(token, { polling: true });

  bot.on('polling_error', (err) => {
    console.error('Polling error:', err.message);
  });

  bot.on('error', (err) => {
    console.error('Bot error:', err.message);
  });

  // Load admins from config
  if (Array.isArray(config.adminIds)) {
    for (const id of config.adminIds) {
      const n = Number(id);
      if (!isNaN(n) && !authorizedIds.includes(n)) { authorizedIds.push(n); saveAdmins(); }
    }
  }

  // If adminId set in config, pre-authorize (legacy)
  if (ADMIN_ID) {
    ADMIN_ID.split(',').forEach(id => {
      const n = parseInt(id.trim());
      if (!isNaN(n) && !authorizedIds.includes(n)) { authorizedIds.push(n); saveAdmins(); }
    });
  }

  // Save bot info for identity checks
  bot.getMe().then(info => { bot.botInfo = info; }).catch(() => {});

  // Detect when bot is added to a group
  bot.on('new_chat_members', (msg) => {
    const botId = bot.botInfo ? bot.botInfo.id : null;
    const added = msg.new_chat_members.find(m => m.is_bot && (botId ? m.id === botId : true));
    if (!added) return;
    const groupId = msg.chat.id;
    const groupName = msg.chat.title || 'группа';
    for (const adminId of authorizedIds) {
      bot.sendMessage(adminId,
        '🤖 Бот добавлен в группу: ' + groupName + '\n\n' +
        'ID группы: ' + groupId + '\n\n' +
        'Чтобы привязать эту группу для новостей, отправьте:\n/setgroup'
      ).catch(() => {});
    }
  });

  bot.onText(/\/start/, (msg) => {
    const chatId = msg.chat.id;
    const isAdmin = authorizedIds.includes(chatId);
    const chatType = msg.chat.type;

    // In groups - show minimal info
    if (chatType === 'group' || chatType === 'supergroup') {
      const hasTarget = config.channelId && String(config.channelId) === String(chatId);
      bot.sendMessage(chatId,
        '🤖 FOX TEAM Бот новостей\n' +
        (hasTarget
          ? '✅ Эта группа привязана для публикации новостей'
          : 'Эта группа не привязана. Сообщите админу ID: ' + chatId)
      );
      return;
    }

    // First user becomes admin if none configured
    if (!ADMIN_ID && authorizedIds.length === 0) {
      authorizedIds.push(chatId); saveAdmins();
      bot.sendMessage(chatId,
        '✅ Вы назначены администратором бота!\n\n' +
        'Как это работает:\n' +
        '1. Добавьте бота в группу\n' +
        '2. В группе напишите /setgroup\n' +
        '3. Теперь любые ваши сообщения в группе → новости на сайте\n\n' +
        'Команды:\n' +
        '/list — последние 5 новостей\n' +
        '/dellast — удалить последнюю новость\n' +
        '/del <id> — удалить по ID\n' +
        '/add <id> — добавить администратора\n' +
        '/setgroup — привязать эту группу\n' +
        '/id — ваш Telegram ID'
      );
      return;
    }

    bot.sendMessage(chatId,
      `FOX TEAM — Бот новостей\n\n` +
      (isAdmin
        ? 'Команды:\n/list — последние новости\n/dellast — удалить последнюю\n/del <id> — удалить по ID\n/add <id> — добавить админа\n/setgroup — привязать группу\n/id — ваш ID'
        : 'У вас нет прав на публикацию новостей.\nВаш ID: ' + chatId),
    );
  });

  bot.onText(/\/id/, (msg) => {
    bot.sendMessage(msg.chat.id, 'Ваш ID: ' + msg.chat.id);
  });

  bot.onText(/\/add (.+)/, (msg, match) => {
    const userId = msg.from ? msg.from.id : msg.chat.id;
    if (!authorizedIds.includes(userId)) {
      return bot.sendMessage(msg.chat.id, 'Нет прав.');
    }
    const id = parseInt(match[1].trim());
    if (isNaN(id)) return bot.sendMessage(msg.chat.id, 'Некорректный ID');
    if (!authorizedIds.includes(id)) { authorizedIds.push(id); saveAdmins(); }
    bot.sendMessage(msg.chat.id, 'ID ' + id + ' добавлен в администраторы');
  });

  bot.on('photo', (msg) => {
    // Skip messages from bound group (handled by auto-publish)
    const boundId = CHANNEL_ID || config.channelId;
    if (boundId && String(msg.chat.id) === boundId) return;
    const userId = msg.from ? msg.from.id : msg.chat.id;
    if (!authorizedIds.includes(userId)) {
      return bot.sendMessage(msg.chat.id, 'Нет прав. Ваш ID: ' + userId);
    }
    bot.sendMessage(msg.chat.id,
      '⚠️ Фото больше не публикуются через личку.\n' +
      'Отправьте фото в привязанную группу — оно сразу появится на сайте.'
    );
  });

  bot.onText(/\/news (.+)/, (msg) => {
    const userId = msg.from ? msg.from.id : msg.chat.id;
    if (!authorizedIds.includes(userId)) {
      return bot.sendMessage(msg.chat.id, 'Нет прав. Ваш ID: ' + userId);
    }
    bot.sendMessage(msg.chat.id,
      '⚠️ /news больше не публикует на сайт.\n' +
      'Теперь новости создаются автоматически из привязанной группы.\n' +
      'Напишите сообщение в группе — оно сразу появится на сайте.'
    );
  });

  bot.onText(/\/list/, (msg) => {
    const news = loadNews();
    if (!news.length) return bot.sendMessage(msg.chat.id, 'Новостей нет');
    const list = news.slice(0, 5).map((n, i) =>
      (i + 1) + '. [' + n.id.slice(0, 6) + '] ' + n.text.slice(0, 80) + (n.text.length > 80 ? '...' : '')
    ).join('\n\n');
    bot.sendMessage(msg.chat.id, 'Последние новости:\n\n' + list + '\n\n/dellast — удалить последнюю\n/del id — удалить по ID');
  });

  bot.onText(/\/dellast/, (msg) => {
    const userId = msg.from ? msg.from.id : msg.chat.id;
    if (!authorizedIds.includes(userId)) return bot.sendMessage(msg.chat.id, 'Нет прав.');
    let news = loadNews();
    if (!news.length) return bot.sendMessage(msg.chat.id, 'Новостей нет');
    const removed = news.shift();
    saveNews(news);
    bot.sendMessage(msg.chat.id, '🗑 Удалено: ' + removed.text.slice(0, 50));
  });

  bot.onText(/\/del (.+)/, (msg, match) => {
    const userId = msg.from ? msg.from.id : msg.chat.id;
    if (!authorizedIds.includes(userId)) return bot.sendMessage(msg.chat.id, 'Нет прав.');
    const id = match[1].trim();
    let news = loadNews();
    const idx = news.findIndex(n => n.id.startsWith(id));
    if (idx === -1) return bot.sendMessage(msg.chat.id, 'Новость не найдена');
    const removed = news.splice(idx, 1)[0];
    saveNews(news);
    bot.sendMessage(msg.chat.id, '🗑 Удалено: ' + removed.text.slice(0, 50));
  });

  // ─── Channel posting ───
  function publishToChannel(newsItem) {
    const chId = CHANNEL_ID || config.channelId;
    if (!chId) return;
    const text = newsItem.text + '\n\n📅 ' + new Date(newsItem.date).toLocaleString('ru-RU');
    if (newsItem.image) {
      const imgPath = path.join(uploadsDir, path.basename(newsItem.image));
      if (fs.existsSync(imgPath)) {
        bot.sendPhoto(chId, imgPath, { caption: text }).catch(() => {});
      } else {
        bot.sendMessage(chId, text).catch(() => {});
      }
    } else {
      bot.sendMessage(chId, text).catch(() => {});
    }
  }

  bot.onText(/\/setgroup/, (msg) => {
    const userId = msg.from.id;
    // Auto-add first admin if none exist
    if (authorizedIds.length === 0 && !authorizedIds.includes(userId)) {
      authorizedIds.push(userId); saveAdmins();
      bot.sendMessage(msg.chat.id, '✅ Вы назначены администратором бота!').catch(() => {});
    }
    if (!authorizedIds.includes(userId)) return bot.sendMessage(msg.chat.id, '❌ Нет прав. Сначала напишите /start боту в личном чате.');
    const groupId = String(msg.chat.id);
    const groupName = msg.chat.title || 'группа';
    config.channelId = groupId;
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
    bot.sendMessage(msg.chat.id,
      '✅ Группа "' + groupName + '" привязана!\n\n' +
      'Теперь все ваши сообщения здесь будут попадать в новости на сайте.\n\n' +
      '⚠️ Важно: в @BotFather отключите "Privacy mode" у бота,\n' +
      'иначе бот будет видеть не все сообщения.'
    );
  });

  bot.onText(/\/setchannel (.+)/, (msg, match) => {
    if (!authorizedIds.includes(msg.from ? msg.from.id : msg.chat.id)) return bot.sendMessage(msg.chat.id, 'Нет прав.');
    const ch = match[1].trim();
    config.channelId = ch;
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
    bot.sendMessage(msg.chat.id, '✅ Канал привязан: ' + ch);
  });

  bot.onText(/\/testchat/, (msg) => {
    const userId = msg.from ? msg.from.id : msg.chat.id;
    if (!authorizedIds.includes(userId)) return bot.sendMessage(msg.chat.id, 'Нет прав.');
    if (!CHANNEL_ID && !config.channelId) return bot.sendMessage(msg.chat.id, 'Цель не настроена. Используйте /setgroup или /setchannel');
    const target = CHANNEL_ID || config.channelId;
    bot.sendMessage(target, '✅ Бот работает!').then(() => {
      bot.sendMessage(msg.chat.id, '✅ Сообщение отправлено!');
    }).catch(() => {
      bot.sendMessage(msg.chat.id, '❌ Ошибка. Бот должен быть участником группы или администратором канала.');
    });
  });

  // ─── Status ───
  bot.onText(/\/status/, (msg) => {
    const userId = msg.from ? msg.from.id : msg.chat.id;
    const isAdmin = authorizedIds.includes(userId);
    const boundId = config.channelId;
    bot.sendMessage(msg.chat.id,
      '📊 Статус:\n' +
      'Бот: ✅ работает\n' +
      'Вы админ: ' + (isAdmin ? '✅' : '❌') + '\n' +
      'Группа привязана: ' + (boundId ? '✅ ' + boundId : '❌') + '\n' +
      'Админов: ' + authorizedIds.length +
      (isAdmin && !boundId ? '\n\nДобавьте бота в группу и напишите /setgroup' : '')
    );
  });

  // ─── Auto-publish from bound group ───
  bot.on('message', (msg) => {
    try {
      const boundId = config.channelId;
      if (!boundId) return;
      if (String(msg.chat.id) !== boundId) return;
      if (!msg.from || msg.from.is_bot) return;
      const userId = msg.from.id;
      if (!authorizedIds.includes(userId)) {
        bot.sendMessage(msg.chat.id, '❌ Нет прав. Напишите /setgroup чтобы стать админом и привязать группу.').catch(() => {});
        return;
      }
      if (msg.text && msg.text.startsWith('/')) return;

      const news = loadNews();

      if (msg.photo) {
        const caption = msg.caption || '';
        const photo = msg.photo[msg.photo.length - 1];
        bot.downloadFile(photo.file_id, uploadsDir).then(p => {
          const filename = path.basename(p);
          const item = {
            id: uuidv4(),
            text: caption,
            image: '/uploads/' + filename,
            date: new Date().toISOString()
          };
          news.unshift(item);
          saveNews(news);
          bot.sendMessage(msg.chat.id, '✅', { reply_to_message_id: msg.message_id }).catch(() => {});
        }).catch(e => console.error('Photo download error:', e.message));
        return;
      }

      if (msg.text) {
        const item = {
          id: uuidv4(),
          text: msg.text,
          image: null,
          date: new Date().toISOString()
        };
        news.unshift(item);
        saveNews(news);
        bot.sendMessage(msg.chat.id, '✅', { reply_to_message_id: msg.message_id }).catch(() => {});
        console.log('News published from group:', msg.text.slice(0, 50));
      }
    } catch (e) {
      console.error('Auto-publish error:', e.message);
    }
  });

  console.log('Bot started');
}

// ─── API ───
app.get('/api/news', (req, res) => {
  res.json(loadNews());
});

app.post('/api/news', (req, res) => {
  const { text } = req.body;
  if (!text) return res.status(400).json({ error: 'text required' });
  const news = loadNews();
  news.unshift({
    id: uuidv4(),
    text,
    image: null,
    date: new Date().toISOString()
  });
  saveNews(news);
  res.json({ ok: true });
});

app.post('/api/news/upload', upload.single('image'), (req, res) => {
  const text = req.body.text || 'Без описания';
  if (!req.file) return res.status(400).json({ error: 'image required' });
  const news = loadNews();
  news.unshift({
    id: uuidv4(),
    text,
    image: '/uploads/' + req.file.filename,
    date: new Date().toISOString()
  });
  saveNews(news);
  res.json({ ok: true, image: '/uploads/' + req.file.filename });
});

app.delete('/api/news/:id', (req, res) => {
  let news = loadNews();
  news = news.filter(n => n.id !== req.params.id);
  saveNews(news);
  res.json({ ok: true });
});

// ─── Start ───
app.listen(PORT, () => {
  console.log('Server: http://localhost:' + PORT);
  console.log('API:   http://localhost:' + PORT + '/api/news');
  console.log('Site:  http://localhost:' + PORT);

  if (BOT_TOKEN) {
    startBot(BOT_TOKEN);
  } else {
    console.log('BOT_TOKEN not set. Bot disabled.');
    console.log('Set in config.json or .env file');
  }
});
