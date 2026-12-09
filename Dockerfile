FROM node:24-slim

WORKDIR /app

ENV NODE_ENV=production \
    PX_HOST=0.0.0.0 \
    PX_SINGLE_ORIGIN=1

COPY package.json ./
COPY server ./server
COPY public ./public

USER node
EXPOSE 8080

# Hosts such as Render and Railway set PORT. Default to 8080 elsewhere.
CMD ["sh", "-c", "PX_APP_PORT=${PORT:-8080} node server/run.ts"]
