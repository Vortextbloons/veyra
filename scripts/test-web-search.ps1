<#
.SYNOPSIS
Runs Veyra's web-search regression tests without opening the desktop app.
.PARAMETER WithModel
Also replays three synthetic search contexts through OpenCode and checks their answers and citations.
The reported model timings exclude live search and page fetching.
#>
param(
    [switch]$WithModel,
    [string]$Model = 'opencode-go/hy4-flash'
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$replayDir = $null
$previousReplayDir = $env:VEYRA_SEARCH_REPLAY_DIR
$previousOpenCodeConfig = $env:OPENCODE_CONFIG_CONTENT
Push-Location -LiteralPath $repoRoot
try {
    if ($WithModel) {
        $opencode = Get-Command opencode -ErrorAction Stop
        $replayDir = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) "veyra-search-$([guid]::NewGuid())")
        $env:VEYRA_SEARCH_REPLAY_DIR = $replayDir.FullName
    }

    & npm.cmd test -- src/__tests__/web-search src/__tests__/lib/search-orchestrator.test.ts
    if ($LASTEXITCODE -ne 0) { throw 'Web search tests failed.' }
    if (!$WithModel) { return }

    $env:OPENCODE_CONFIG_CONTENT = '{"permission":"deny"}'
    foreach ($fixtureName in 'docs', 'release', 'comparison') {
        $fixture = Get-Content -Raw -LiteralPath (Join-Path $replayDir.FullName "$fixtureName.json") | ConvertFrom-Json
        $modelPrompt = @"
This is a synthetic search replay. Answer the question using only the supplied search evidence.
Prefer matching extracted page content over snippets. Cite the evidence URL for your answer.

Question: $($fixture.query)

$($fixture.context)
"@
        Push-Location -LiteralPath $replayDir.FullName
        try {
            $timer = [Diagnostics.Stopwatch]::StartNew()
            $answer = $modelPrompt | & $opencode run --standalone --archived --model $Model --format json 'Answer the search replay supplied on stdin.'
            if ($LASTEXITCODE -ne 0) { throw "OpenCode failed on $fixtureName." }
            $events = $answer | ForEach-Object { ConvertFrom-Json -InputObject $_ }
            $errorEvent = $events | Where-Object { $_.type -eq 'error' } | Select-Object -First 1
            if ($errorEvent) { throw "OpenCode failed on $fixtureName ($($errorEvent.error.name))." }
            $response = ($events | Where-Object { $_.type -eq 'text' } | ForEach-Object { $_.part.text }) -join "`n"
            Write-Output "$fixtureName ($($timer.ElapsedMilliseconds) ms, model only)"
            Write-Output $response
            $expected = if ($fixtureName -eq 'comparison') { 'Northwind[^\d]+14\s*hours[\s\S]*Southport[^\d]+11\s*hours|Southport[^\d]+11\s*hours[\s\S]*Northwind[^\d]+14\s*hours' } else { [regex]::Escape($fixture.expected) }
            if ($response -notmatch $expected -or !$response.Contains($fixture.sourceUrl)) {
                throw "The $fixtureName answer omitted the expected claim or citation."
            }
        } finally {
            Pop-Location
        }
    }
} finally {
    Pop-Location
    $env:VEYRA_SEARCH_REPLAY_DIR = $previousReplayDir
    $env:OPENCODE_CONFIG_CONTENT = $previousOpenCodeConfig
    if ($replayDir) {
        foreach ($fixtureName in 'docs', 'release', 'comparison') {
            $fixturePath = Join-Path $replayDir.FullName "$fixtureName.json"
            if (Test-Path -LiteralPath $fixturePath) { Remove-Item -LiteralPath $fixturePath }
        }
        Remove-Item -LiteralPath $replayDir.FullName
    }
}
