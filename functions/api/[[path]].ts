import worker from '../../worker/index';

export async function onRequest(context: {
  request: Request;
  env: any;
}): Promise<Response> {
  return worker.fetch(context.request, context.env);
}
