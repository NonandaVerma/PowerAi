import { Router } from 'express';
import { verifyGitHubSignature } from '../../config/crypto.js';
import { UnauthorizedError } from '../../middleware/errorHandler.js';

export function createWebhooksRouter({ eventBus }) {
  const router = Router();

  router.post('/github', async (req, res, next) => {
    try {
      const signature = req.headers['x-hub-signature-256'];
      const rawBody = req.rawBody || JSON.stringify(req.body);
      if (!verifyGitHubSignature(rawBody, signature)) {
        throw new UnauthorizedError('Invalid GitHub webhook signature');
      }

      const eventName = req.headers['x-github-event'] || 'unknown';
      await eventBus.publish({
        event: 'GITHUB_WEBHOOK_RECEIVED',
        payload: {
          githubEvent: eventName,
          repository: req.body?.repository?.full_name || null,
          ref: req.body?.ref || null,
        },
      });

      res.status(202).json({ success: true, data: { received: true, event: eventName } });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
