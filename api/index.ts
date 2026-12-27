import type { Request, Response } from 'express';
import { createApp } from '../server.ts';

let appPromise: ReturnType<typeof createApp> | null = null;

export default async function handler(req: Request, res: Response) {
  appPromise ??= createApp({ includeFrontend: false });
  const app = await appPromise;
  return app(req, res);
}
