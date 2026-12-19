# syntax=docker/dockerfile:1
# The ASP.NET API. Build from the repository root:
#   docker build -f backend/Dockerfile -t bytelog-api .

FROM mcr.microsoft.com/dotnet/sdk:9.0 AS build
WORKDIR /src
COPY LICENSE ./
COPY backend/Bytelog.Api/Bytelog.Api.csproj backend/Bytelog.Api/
RUN dotnet restore backend/Bytelog.Api/Bytelog.Api.csproj
COPY backend/Bytelog.Api/ backend/Bytelog.Api/
RUN dotnet publish backend/Bytelog.Api/Bytelog.Api.csproj -c Release -o /out --no-restore -p:UseAppHost=false

FROM mcr.microsoft.com/dotnet/aspnet:9.0
WORKDIR /app
# Everything bytelog keeps (uploads, the secret key, the database settings the setup wizard wrote,
# GeoIP data) lives under /app/storage: mount a volume there. Owned by the image's non-root user.
RUN mkdir -p /app/storage && chown "$APP_UID" /app/storage
COPY --from=build /out ./
ENV ASPNETCORE_URLS=http://+:8080 \
    ASPNETCORE_ENVIRONMENT=Production \
    DOTNET_NOLOGO=1
USER $APP_UID
VOLUME ["/app/storage"]
EXPOSE 8080
ENTRYPOINT ["dotnet", "Bytelog.Api.dll"]
