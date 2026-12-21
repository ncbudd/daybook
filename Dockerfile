# The base image by digest, so that a moved tag changes nothing unnoticed;
# written out in both FROM lines, which Dependabot reads (it does not follow an ARG).
# Keep the two the same (multi-platform index, Node 24.24.0, 2026-12-16).

# --- build ---------------------------------------------------------------
# The bundle is the same for every platform, so it is built once on the
# builder's own platform; only the small runtime stage below is per platform
# (a multi-platform build needs no emulated npm install).
FROM --platform=$BUILDPLATFORM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /app
COPY package.json package-lock.json ./
# No dependency needs an install script (the lockfile has none outside
# macOS), so none gets to run code here.
RUN npm ci --no-audit --no-fund --ignore-scripts
# The public address of the app (the DAV proxy answers only for its host
# name) and the links the app shows (privacy policy, terms, contact; an empty
# one is not shown). Declared after the install so that
# changing them keeps its layer cached:
#   docker build --build-arg VITE_APP_URL=https://calendar.example.com .
ARG VITE_APP_URL=""
ARG VITE_PRIVACY_URL=""
ARG VITE_TERMS_URL=""
ARG VITE_CONTACT_URL=""
COPY . .
# Runs the prebuild step (third-party notices) as well.
RUN npm run build

# --- runtime -------------------------------------------------------------
# Zero-dependency Node server: serves dist/ and the /dav-proxy endpoint.
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
LABEL org.opencontainers.image.title="Daybook" \
      org.opencontainers.image.description="Daybook: calendar and tasks for Fastmail (a fork of Calendar CE by patryk.pro)" \
      org.opencontainers.image.source="https://github.com/ncbudd/daybook" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.base.name="docker.io/library/node:24-alpine"
WORKDIR /app
# The host names the DAV proxy answers for come from the app's address, so
# the build argument is carried over (the environment can still override it).
ARG VITE_APP_URL=""
ENV NODE_ENV=production PORT=8787 HOST=0.0.0.0 VITE_APP_URL=${VITE_APP_URL}
COPY --from=build /app/dist ./dist
# Only the modules the server runs: no tests, no type declarations.
COPY server/*.mjs ./server/
COPY server/daybook/*.mjs ./server/daybook/
# The licence of the app; its third-party notices are in dist/.
COPY package.json LICENSE ./
# Daybook keeps its login, sessions and sealed Fastmail app password here.
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
ENV DAYBOOK_DATA_DIR=/data
VOLUME /data
USER node
EXPOSE 8787
# Shell form, so the port is the one the container was started with.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD wget -qO /dev/null "http://127.0.0.1:${PORT:-8787}/" || exit 1
CMD ["node", "server/server.mjs"]
