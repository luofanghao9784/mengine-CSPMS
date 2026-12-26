ARG BASE_IMAGE=onlyoffice/documentserver:latest
FROM ${BASE_IMAGE}
ENV LD_LIBRARY_PATH=/var/www/onlyoffice/documentserver/server/FileConverter/bin
COPY *.otf /usr/local/share/fonts/cspms/
RUN set -eu; \
    chmod -R a+rX /usr/local/share/fonts/cspms; \
    base=/var/www/onlyoffice/documentserver; \
    "$base/server/tools/allfontsgen" --input="$base/core-fonts" \
      --input=/usr/local/share/fonts/cspms \
      --allfonts="$LD_LIBRARY_PATH/AllFonts.js" \
      --selection="$LD_LIBRARY_PATH/font_selection.bin" \
      --use-system=true --use-system-user-fonts=false; \
    test -s "$LD_LIBRARY_PATH/font_selection.bin"
HEALTHCHECK NONE
USER nobody
WORKDIR /tmp
ENV HOME=/tmp
ENTRYPOINT ["/bin/sh", "-ec"]
