FROM node:24-bookworm-slim AS dependencies

WORKDIR /app

COPY package.json package-lock.json ./
COPY packages ./packages

RUN npm ci --omit=dev

FROM node:24-bookworm-slim AS runtime

ENV NODE_ENV=production \
  UNIFIED_SOCIAL_HOME=/data \
  UNIFIED_SOCIAL_WEB_DIR=/app/empty-ui \
  UNIFIED_SOCIAL_INTERNET_PORT=4781 \
  UNIFIED_SOCIAL_INTERNET_BIND_HOST=0.0.0.0

WORKDIR /app

COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=dependencies --chown=node:node /app/packages ./packages
COPY --chown=node:node package.json package-lock.json ./

RUN mkdir -p /data /app/empty-ui && chown node:node /data /app/empty-ui

USER node

VOLUME ["/data"]
EXPOSE 4781

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "const http=require('node:http');const u=new URL(process.env.UNIFIED_SOCIAL_INTERNET_URL);const port=process.env.UNIFIED_SOCIAL_INTERNET_PORT||4781;http.get({hostname:'127.0.0.1',port,path:'/v1/health',headers:{host:u.host,'x-forwarded-proto':'https'}},(r)=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"]

CMD ["node", "packages/cli/bin/unified-social.js", "start", "--no-open", "--no-lan"]
