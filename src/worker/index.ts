import { app } from './app';
import type { Bindings } from './env';
import { runScheduler } from './scheduler';

export { app };

export default {
  fetch(request: Request, env: Bindings, ctx: ExecutionContext): Promise<Response> | Response {
    return app.fetch(request, env, ctx);
  },

  async scheduled(
    controller: ScheduledController,
    env: Bindings,
    ctx: ExecutionContext,
  ): Promise<void> {
    const scheduledTime = controller?.scheduledTime ? new Date(controller.scheduledTime) : new Date();
    const promise = runScheduler(env, scheduledTime);
    ctx.waitUntil(promise);
    await promise;
  },
};
