# Opens the offline Viewer acceptance samples using the installed cu-pr extension.
$ErrorActionPreference = 'Stop'
$azd = Get-Command azd -CommandType Application | Select-Object -First 1
$fixtures = Join-Path $PSScriptRoot '..\tests\fixtures'
$sources = @(
    'mixed-financial-docs.pdf'
    'receipt.png'
    'large-bank-statement.pdf'
    'labels\invoice.pdf'
    'labels\invoice-multipage.pdf'
    'embedded-simple-pdf-nested.zip'
    'business-documents\business-documents.zip'
    'business-documents\operations-review.pdf'
    'office\word-accessibility-checklist.docx'
)
$heicInput = 'images\example.heic'
$heicGeometry = 'images\example.synthetic.cu.json'
$heicSample = 'images\synthetic-heic.heic'
$inputs = $sources + $heicSample
foreach ($source in $sources) {
    foreach ($file in $source, "$source.result.json") {
        if (-not (Test-Path -LiteralPath (Join-Path $fixtures $file) -PathType Leaf)) {
            throw "Missing Viewer sample: $file. No analysis was started."
        }
    }
}
foreach ($file in $heicInput, $heicGeometry) {
    if (-not (Test-Path -LiteralPath (Join-Path $fixtures $file) -PathType Leaf)) {
        throw "Missing Viewer sample: $file. No analysis was started."
    }
}

$directory = Join-Path (Join-Path $env:LOCALAPPDATA 'Temp') ('cu-pr-viewer-samples-' + [guid]::NewGuid().ToString('N'))
$offline = @{
    AZURE_DEV_COLLECT_TELEMETRY = 'no'
    AZD_SKIP_UPDATE_CHECK = 'true'
    HTTP_PROXY = 'http://127.0.0.1:1'
    HTTPS_PROXY = 'http://127.0.0.1:1'
    ALL_PROXY = 'http://127.0.0.1:1'
    NO_PROXY = 'localhost,127.0.0.1,::1'
}
$previous = @{}
foreach ($key in $offline.Keys) {
    $previous[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
}

New-Item -ItemType Directory -Path $directory | Out-Null
try {
    foreach ($source in $sources) {
        $target = Join-Path $directory $source
        $parent = Split-Path -Parent $target
        if (-not (Test-Path -LiteralPath $parent -PathType Container)) {
            New-Item -ItemType Directory -Path $parent | Out-Null
        }
        Copy-Item -LiteralPath (Join-Path $fixtures $source) -Destination $target
        Copy-Item -LiteralPath (Join-Path $fixtures "$source.result.json") -Destination "$target.result.json"
        $labels = Join-Path $fixtures "$source.labels.json"
        if (Test-Path -LiteralPath $labels -PathType Leaf) {
            Copy-Item -LiteralPath $labels -Destination "$target.labels.json"
        }
    }
    $target = Join-Path $directory $heicSample
    New-Item -ItemType Directory -Path (Split-Path -Parent $target) | Out-Null
    Copy-Item -LiteralPath (Join-Path $fixtures $heicInput) -Destination $target
    # Wrap the existing synthetic geometry fixture for cu-pr's saved-response reader.
    $geometry = Get-Content -LiteralPath (Join-Path $fixtures $heicGeometry) -Raw | ConvertFrom-Json -AsHashtable
    $geometry.analyzerId = 'synthetic-heic-geometry'
    @{ status = 'Succeeded'; result = $geometry } | ConvertTo-Json -Depth 12 |
        Set-Content -LiteralPath "$target.result.json" -Encoding utf8

    foreach ($key in $offline.Keys) {
        [Environment]::SetEnvironmentVariable($key, $offline[$key], 'Process')
    }
    Push-Location -LiteralPath $directory
    try {
        & $azd.Source ai cu-pr analyze @inputs --view --output json --on-existing skip --no-prompt
        if ($LASTEXITCODE -ne 0) {
            throw "cu-pr exited with code $LASTEXITCODE."
        }
    } finally {
        Pop-Location
    }
} finally {
    foreach ($key in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($key, $previous[$key], 'Process')
    }
    foreach ($source in $inputs) {
        foreach ($file in $source, "$source.result.json", "$source.labels.json") {
            $staged = Join-Path $directory $file
            if (Test-Path -LiteralPath $staged -PathType Leaf) { Remove-Item -LiteralPath $staged }
        }
    }
    $sampleFolders = $inputs | ForEach-Object { Split-Path -Parent $_ } | Where-Object { $_ } | Sort-Object -Unique
    foreach ($folder in $sampleFolders) {
        $stagedFolder = Join-Path $directory $folder
        if (Test-Path -LiteralPath $stagedFolder -PathType Container) { [IO.Directory]::Delete($stagedFolder) }
    }
    [IO.Directory]::Delete($directory)
}
