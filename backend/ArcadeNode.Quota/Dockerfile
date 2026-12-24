# Carries the quota driver to the nodes. It is never run as a container: arcadenode-quota-update copies /app to the host.
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY ArcadeNode.Quota.csproj ./
RUN dotnet restore -r linux-x64
COPY *.cs ./
RUN dotnet publish --no-restore -c Release -r linux-x64 --self-contained true -o /out

FROM scratch
COPY --from=build /out /app
