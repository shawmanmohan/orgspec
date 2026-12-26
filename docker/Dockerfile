# OrgSpec's local service, for one person on their own machine. Start it with docker/start.sh.
# No credentials belong in this image: you sign in inside the container and they stay in its volume.

FROM node:24-trixie-slim AS build
WORKDIR /src
RUN npm install -g pnpm@10.18.3
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json LICENSE README.md ./
COPY packages packages
COPY scripts scripts
COPY examples examples
RUN pnpm install --frozen-lockfile && pnpm build && node scripts/npm-package.mjs

FROM buildpack-deps:trixie-scm AS gh
ARG GH_VERSION=2.108.0
RUN set -eu; \
    name="gh_${GH_VERSION}_linux_$(dpkg --print-architecture)"; \
    base="https://github.com/cli/cli/releases/download/v${GH_VERSION}"; \
    cd /tmp; \
    curl -fsSLO "$base/$name.tar.gz"; \
    curl -fsSL "$base/gh_${GH_VERSION}_checksums.txt" | grep " $name.tar.gz\$" | sha256sum -c -; \
    tar -xzf "$name.tar.gz"; \
    install -m 0755 "$name/bin/gh" /usr/local/bin/gh

# Debian with git, ssh and curl.
FROM buildpack-deps:trixie-scm
ARG CLAUDE_CODE_VERSION=2.1.358
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && npm install -g --allow-scripts=@anthropic-ai/claude-code "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
 && npm cache clean --force \
 && useradd --create-home --uid 1000 --shell /bin/bash orgspec
COPY --from=gh /usr/local/bin/gh /usr/local/bin/gh
COPY --from=build /src/dist/npm /opt/orgspec
COPY docker/service.mjs docker/demo.mjs /opt/orgspec/docker/
COPY --chmod=0755 docker/bin/ /usr/local/bin/
RUN ln -s /opt/orgspec/bin/orgspec.cjs /usr/local/bin/orgspec \
 && ln -s /opt/orgspec/demo/demo-workplace.mjs /usr/local/bin/orgspec-demo-workplace

# A container has no OS keychain, so keys go in a 0600 file in the volume.
ENV ORGSPEC_KEYSTORE=file DISABLE_AUTOUPDATER=1
USER orgspec
WORKDIR /home/orgspec
VOLUME /home/orgspec
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=1s CMD ["orgspec-login-url", "--check"]
CMD ["node", "/opt/orgspec/docker/service.mjs"]
