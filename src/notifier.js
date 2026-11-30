// Optional Smartphone Push Notification Service (Zero Hardcoded Tokens)
// Supports ntfy.sh, Telegram Bot, and Discord Webhook

export class SmartphoneNotifier {
  constructor(options = {}) {
    this.reloadConfig(options);
  }

  reloadConfig(options = {}) {
    this.telegramToken = (options.telegramToken ?? this.telegramToken ?? '').trim();
    this.telegramChatId = (options.telegramChatId ?? this.telegramChatId ?? '').trim();
    this.discordWebhookUrl = (options.discordWebhookUrl ?? this.discordWebhookUrl ?? '').trim();
    this.ntfyTopic = (options.ntfyTopic ?? this.ntfyTopic ?? '').trim();
  }

  isConfigured() {
    return Boolean(
      (this.telegramToken && this.telegramChatId) ||
      this.discordWebhookUrl ||
      this.ntfyTopic
    );
  }

  getConfigSummary() {
    return {
      configured: this.isConfigured(),
      telegram: Boolean(this.telegramToken && this.telegramChatId),
      discord: Boolean(this.discordWebhookUrl),
      ntfy: Boolean(this.ntfyTopic),
      ntfyTopic: this.ntfyTopic || ''
    };
  }

  exportConfig() {
    return {
      telegramToken: this.telegramToken,
      telegramChatId: this.telegramChatId,
      discordWebhookUrl: this.discordWebhookUrl,
      ntfyTopic: this.ntfyTopic
    };
  }

  async send(title, plainMessage, options = {}) {
    const promises = [];
    if (this.telegramToken && this.telegramChatId) {
      promises.push(this.sendTelegram(`<b>${this.escapeHtml(title)}</b>\n\n${this.escapeHtml(plainMessage)}`));
    }
    if (this.ntfyTopic) {
      promises.push(this.sendNtfy(title, plainMessage, options));
    }
    if (this.discordWebhookUrl) {
      promises.push(this.sendDiscord(title, plainMessage, options));
    }
    if (promises.length === 0) {
      return { sent: false, reason: 'No notification channels configured' };
    }
    const results = await Promise.allSettled(promises);
    return {
      sent: true,
      results: results.map(r => r.status === 'fulfilled' ? r.value : { error: r.reason?.message })
    };
  }

  async sendPassNotification(alpha) {
    const sharpe = alpha.sharpe != null ? Number(alpha.sharpe).toFixed(2) : 'N/A';
    const fitness = alpha.fitness != null ? Number(alpha.fitness).toFixed(2) : 'N/A';
    const tvr = alpha.turnover != null ? `${(alpha.turnover * 100).toFixed(1)}%` : 'N/A';
    const title = `PASSED Alpha [${alpha.accountLabel}] (Sharpe ${sharpe})`;
    const msg = `Account: ${alpha.accountLabel}\nCode: ${alpha.code}\nSharpe: ${sharpe} | Fitness: ${fitness} | Turnover: ${tvr}\nID: ${alpha.id}`;
    return this.send(title, msg, { priority: 'high', tags: 'star,chart_with_upwards_trend' });
  }

  async sendPromisingNotification(alpha) {
    const sharpe = alpha.sharpe != null ? Number(alpha.sharpe).toFixed(2) : 'N/A';
    const fitness = alpha.fitness != null ? Number(alpha.fitness).toFixed(2) : 'N/A';
    const title = `Promising Alpha [${alpha.accountLabel}] (Sharpe ${sharpe})`;
    const msg = `Account: ${alpha.accountLabel}\nCode: ${alpha.code}\nSharpe: ${sharpe} | Fitness: ${fitness}`;
    return this.send(title, msg, { priority: 'default', tags: 'bulb' });
  }

  async sendTestNotification() {
    return this.send(
      'WQ Multi-Account Local Agent Test',
      'Push notifications are working for your local multi-account simulator!',
      { priority: 'default', tags: 'white_check_mark' }
    );
  }

  async sendTelegram(htmlMessage) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${this.telegramToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: this.telegramChatId,
          text: htmlMessage,
          parse_mode: 'HTML',
          disable_web_page_preview: true
        })
      });
      if (!res.ok) throw new Error(`Telegram ${res.status}`);
      return { channel: 'telegram', success: true };
    } catch (e) {
      return { channel: 'telegram', success: false, error: e.message };
    }
  }

  async sendNtfy(title, message, options = {}) {
    try {
      const priority = options.priority === 'high' ? '4' : '3';
      const res = await fetch(`https://ntfy.sh/${encodeURIComponent(this.ntfyTopic)}`, {
        method: 'POST',
        headers: {
          Title: title,
          Priority: priority,
          Tags: options.tags || 'bell'
        },
        body: message
      });
      if (!res.ok) throw new Error(`ntfy ${res.status}`);
      return { channel: 'ntfy', success: true };
    } catch (e) {
      return { channel: 'ntfy', success: false, error: e.message };
    }
  }

  async sendDiscord(title, message, options = {}) {
    try {
      const color = options.priority === 'high' ? 0x10b981 : 0x38bdf8;
      const res = await fetch(this.discordWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          embeds: [{
            title,
            description: message,
            color,
            timestamp: new Date().toISOString()
          }]
        })
      });
      if (!res.ok) throw new Error(`Discord ${res.status}`);
      return { channel: 'discord', success: true };
    } catch (e) {
      return { channel: 'discord', success: false, error: e.message };
    }
  }

  escapeHtml(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
}

