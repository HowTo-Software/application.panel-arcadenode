# The API image of a release: the normal build plus the cartridges, so both always change together.
ARG BASE
FROM ${BASE}
COPY cartridges /app/cartridges
