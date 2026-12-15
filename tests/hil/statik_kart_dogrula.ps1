# Statik RTOS nesneli firmware'in kart dogrulamasi (ST-06, 08.12.2026): uc profili sirayla yukler, kisa kart testlerini
# kosar, her adimda GECTI / KALDI basar. Kartta urun (statik) birakilir. Kart ve ST-LINK bagli, COM portu bos olmali.
# Kullanim: powershell -ExecutionPolicy Bypass -File tests\hil\statik_kart_dogrula.ps1 -Port COM6
param(
    [string]$Port = 'COM6'
)
$ErrorActionPreference = 'Stop'
$Root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$Cli = 'C:\Program Files\STMicroelectronics\STM32Cube\STM32CubeProgrammer\bin\STM32_Programmer_CLI.exe'
$Fw = Join-Path $Root 'results\fw'
$Out = Join-Path $Root 'results\statik'
$Sonuc = [ordered]@{}

if (-not (Test-Path $Cli)) { throw "STM32_Programmer_CLI bulunamadi: $Cli" }
New-Item -ItemType Directory -Force $Out | Out-Null
Set-Location $Root

# Bir ELF'i SWD ile yazar (-w), dogrular (-v), karti baslatir (-rst); basarisizsa durur
function Write-Elf([string]$Elf) {
    & $Cli -c port=SWD -w (Join-Path $Fw $Elf) -v -rst | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Yukleme basarisiz: $Elf" }
    Start-Sleep -Seconds 2
}

# Bir test komutunu kosar, cikis koduna gore GECTI / KALDI yazar
function Invoke-Adim([string]$Ad, [scriptblock]$Komut) {
    $ErrorActionPreference = 'Continue'     # PS 5.1: yonlendirilen stderr satiri 'Stop' altinda betigi durdururdu
    & $Komut *> (Join-Path $Out (($Ad -replace '[^A-Za-z0-9_-]', '_') + '.log'))
    $Sonuc[$Ad] = if ($LASTEXITCODE -eq 0) { 'GECTI' } else { 'KALDI' }
    Write-Host ("{0,-28} {1}" -f $Ad, $Sonuc[$Ad])
}

# 1) Urun: depo senaryolari, hat tikanmasi, ilk besleme; heap artik uygulama tarafindan kullanilmaz
Write-Elf 'RTOS_Final_Project_product_statik.elf'
Invoke-Adim 'urun HIL-01, HIL-03' { node tests\hil\test_hil.js --port $Port --only HIL-01,HIL-03 --out results\statik\hil }
Invoke-Adim 'urun FI-06, WD-02' { python -I tests\hil\product_fi.py --port $Port --test FI-06,WD-02 --out (Join-Path $Out 'fi') }
$Ozet = Get-Content (Join-Path $Out 'hil\hil_ozet.json') -Raw | ConvertFrom-Json
$HeapMin = ($Ozet | ForEach-Object { $_.heap_min } | Measure-Object -Maximum).Maximum
$HeapFree = ($Ozet | ForEach-Object { $_.heap_free } | Measure-Object -Maximum).Maximum
# 48 KB heap; once uygulama 34 KB aliyordu (bos en az 14 296 B). Statikte (CubeMX defaultTask dahil) heap'ten hic bellek
# alinmaz: heap_4 sayaclari ilk tahsise kadar 0 kalir, beklenen 0 / 0 (heap kullanilmiyor).
$Sonuc['urun heap kullanilmiyor'] = if (($HeapMin -eq 0) -and ($HeapFree -eq 0)) { 'GECTI' } else { 'KALDI' }
Write-Host ("{0,-28} {1} (heap_free {2} B, heap_min {3} B)" -f 'urun heap kullanilmiyor', $Sonuc['urun heap kullanilmiyor'], $HeapFree, $HeapMin)

# 2) PRIO_LAB: oncelik deneyi (binary semaphore / mutex / sayacli kapi), 3 tekrar
Write-Elf 'RTOS_Final_Project_prio_lab_statik.elf'
Invoke-Adim 'PRIO_LAB LAB-01..03' { python -I tests\hil\prio_lab.py --port $Port --tekrar 3 --out (Join-Path $Out 'lab') }

# 3) Bring-up: saat ve HELLO yankisi (goz ve dugme adimlari yok)
Write-Elf 'RTOS_Final_Project_bringup_statik.elf'
Invoke-Adim 'bring-up HW-01, HW-02' { python -I tests\hil\bringup.py --port $Port --test HW-01,HW-02 --hello-n 1000 --no-prompt --out (Join-Path $Out 'bringup') }

# Kartta urun birakilir
Write-Elf 'RTOS_Final_Project_product_statik.elf'
$Kalan = @($Sonuc.Values | Where-Object { $_ -ne 'GECTI' }).Count
Write-Host ("OZET: {0} / {1} GECTI; kayitlar {2}" -f ($Sonuc.Count - $Kalan), $Sonuc.Count, $Out)
if ($Kalan -ne 0) { exit 1 }
