FROM python:3.14-alpine
WORKDIR /app
COPY server/ server/
COPY web/ web/
EXPOSE 80
CMD ["python3", "server/serve.py", "--host", "0.0.0.0", "--port", "80"]
