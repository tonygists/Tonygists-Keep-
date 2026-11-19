import worker from '../../worker/index';

export async function onRequest(context: {
  request: Request;
  env: any;
}): Promise<Response> {
  try {
    return await worker.fetch(context.request, context.env);
  } catch (err: any) {
    return new Response(
      JSON.stringify({ error: err?.message || 'Cloudflare API function error' }),
      {
        status: 500,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
          'Access-Control-Allow-Headers':
            'Content-Type, Authorization, X-Admin-Session, X-APK-Filename, X-App-Name, X-App-Version, X-Version-Code, X-Release-Date, X-Release-Notes, X-Button-Text, X-Is-Active',
        },
      }
    );
  }
}
