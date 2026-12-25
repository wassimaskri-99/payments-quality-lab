// The browser only knows /api, on its own origin: no CORS on payments-api, and its address stays out of the code.
export default {
  '/api': {
    target: process.env.PAYMENTS_API_URL ?? 'http://127.0.0.1:3000',
    pathRewrite: { '^/api': '' },
  },
};
