FROM nginxinc/nginx-unprivileged:stable-alpine

COPY portfolio/dist/ /usr/share/nginx/html/

EXPOSE 8080
