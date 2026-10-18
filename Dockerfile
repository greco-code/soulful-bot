FROM node:24-alpine AS development
WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
COPY migrations ./migrations
RUN yarn build
CMD ["node", "build/index.js"]

FROM node:24-alpine AS production-dependencies
WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile --production && yarn cache clean

FROM node:24-alpine AS production
WORKDIR /app
ENV NODE_ENV=production
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=development /app/build ./build
COPY migrations ./migrations
COPY package.json ./
RUN mkdir logs && chown node:node logs
USER node
CMD ["node", "build/index.js"]
