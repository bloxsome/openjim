import { FakeEmailProvider, FakePushProvider, FakeSmsProvider } from '@openjim/provider-kit';
import type { FastifyPluginAsync } from 'fastify';
import type { AppDeps } from '../../app.js';
import { isLocal } from '../../config.js';
import { escapeHtml } from './render.js';

/**
 * Development only: a page showing what the fake providers "sent", so a
 * password reset can be followed without a mail account. It shows sign-in
 * links to anyone who opens it, so it exists only when nothing about the
 * server is set up to be reached from elsewhere.
 */
export const devOutboxRoutes =
  ({ config, messaging }: AppDeps): FastifyPluginAsync =>
  async (app) => {
    if (config.env !== 'development' || ![config.publicApiUrl, config.publicWebUrl, ...config.webOrigins].every(isLocal)) return;

    app.get('/dev/outbox', { schema: { hide: true } }, async (_req, reply) => {
      const emails = messaging.list('email').flatMap((p) => (p instanceof FakeEmailProvider ? p.sent : []));
      const texts = messaging.list('sms').flatMap((p) => (p instanceof FakeSmsProvider ? p.sent : []));
      const notifications = messaging.list('push').flatMap((p) => (p instanceof FakePushProvider ? p.sent : []));
      const items = [
        ...emails.map((m) => ({ at: m.at, to: m.input.to.address, title: m.input.subject, html: `<iframe sandbox="allow-popups allow-top-navigation-by-user-activation" srcdoc="${escapeHtml(m.input.html)}"></iframe>` })),
        ...texts.map((m) => ({ at: m.at, to: m.input.to, title: 'Text message', html: `<pre>${escapeHtml(m.input.body)}</pre>` })),
        ...notifications.map(({ at, input }) => ({ at, to: input.token, title: input.title, html: `<pre>${escapeHtml(input.body)}</pre><pre data-link>${escapeHtml(JSON.stringify(input.data))}</pre>` })),
      ].sort((a, b) => b.at.getTime() - a.at.getTime());
      const list = items.map(
        (i) => `<details><summary>${i.at.toISOString().slice(11, 19)} <b>${escapeHtml(i.to)}</b> ${escapeHtml(i.title)}</summary>${i.html}</details>`,
      );
      return reply
        .type('text/html')
        .send(
          `<!doctype html><meta charset="utf-8"><title>Outbox</title><style>body{font:15px system-ui;max-width:760px;margin:2rem auto;padding:0 1rem}details{border-bottom:1px solid #ddd;padding:.6rem 0}iframe{width:100%;height:480px;border:1px solid #ddd;margin-top:.6rem}</style><h1>Outbox</h1><p>Messages the development providers would have sent, newest first. Nothing left this computer.</p>${list.join('') || '<p>Nothing yet.</p>'}`,
        );
    });
  };
