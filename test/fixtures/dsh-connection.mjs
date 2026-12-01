import { pathToFileURL } from 'node:url';

export async function mountFixtureHostConnection(root, resolveModule) {
  const { ConnectionAuthentication, HostConnectionService } =
    await import(pathToFileURL(resolveModule('@deepseek-ai/dsh-client-connection')));
  const web = await root.plugin({
    name: 'fixture-web',
    apply(ctx) { ctx.provide('webServer', { port: 17850 }); },
  }).await();
  const authentication = ConnectionAuthentication ? await root.plugin({
    name: 'fixture-authentication',
    apply(ctx) { new ConnectionAuthentication(ctx); },
  }).await() : null;
  const connection = await root.plugin({
    name: 'fixture-connection',
    inject: authentication ? ['connection.authentication'] : [],
    apply(ctx) { new HostConnectionService(ctx, [], { isAuthenticated: () => true }); },
  }).await();

  return async () => {
    await connection.dispose();
    await authentication?.dispose();
    await web.dispose();
  };
}
