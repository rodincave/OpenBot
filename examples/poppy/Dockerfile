FROM oven/bun:1.3.6 AS deps
WORKDIR /srv/examples/poppy
COPY examples/poppy/package.json examples/poppy/bun.lock ./
RUN bun install --frozen-lockfile --production --ignore-scripts
FROM node:24-bookworm-slim
WORKDIR /srv/examples/poppy
COPY --from=deps /srv/examples/poppy/node_modules ./node_modules
COPY examples /srv/examples
ENV NODE_ENV=production PLAYWRIGHT_BROWSERS_PATH=/opt/pw
RUN ./node_modules/.bin/playwright install --with-deps chromium --only-shell && chmod -R a+rX /opt/pw
USER node
EXPOSE 8080
CMD ["node","--experimental-transform-types","web.mjs"]
