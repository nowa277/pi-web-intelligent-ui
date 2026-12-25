param([string]$BaseUrl = "http://localhost:8787")
$ErrorActionPreference = 'Stop'
docker compose up -d --build
Invoke-RestMethod "$BaseUrl/health" | ConvertTo-Json
Write-Output "MCP endpoint: $BaseUrl/mcp"
