FROM node:26-alpine

ENV NODE_ENV=production
WORKDIR /srv/nightjar

COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --chown=node:node index.js ./index.js
COPY --chown=node:node lib ./lib

USER node
EXPOSE 27017/tcp
CMD ["node", "index.js"]
