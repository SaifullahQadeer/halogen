# HALOGEN: the game server and the built client from one container, one port (2567).
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
RUN npm ci && npm run build
ENV NODE_ENV=production PORT=2567
EXPOSE 2567
CMD ["npm", "run", "serve", "-w", "@halogen/server"]
