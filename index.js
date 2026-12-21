import { createGateway } from '#gateway';

const app = createGateway(process.env);
await app.listen({ port: Number(process.env['PORT'] || 3000), host: '0.0.0.0' });
