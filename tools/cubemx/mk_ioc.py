# RTOS_Final_Project.ioc üretici: RTOS_IMU.ioc (CubeMX 6.18.1, FreeRTOS+SPI2+USART1, kartta çalışmış) tabanı,
# LTDC/FMC/LCD pinleri ST kart şablonundan, değerler docs/03, 05, 09, 10'dan.
import re
import sys

BASE = r"C:/Users/Asus/Documents/GitHub/RTOS_IMU/RTOS_IMU.ioc"
BOARD = r"C:/Program Files/STMicroelectronics/STM32Cube/STM32CubeMX/db/plugins/boardmanager/boards/C70_Discovery_STM32F746G-DISCO_STM32F746NGH_Board_AllConfig.ioc"
OUT = sys.argv[1]


def read_kv(path):
    kv = {}
    with open(path, encoding='utf-8') as f:
        for line in f:
            line = line.rstrip('\n')
            if not line or line.startswith('#') or '=' not in line:
                continue
            k, v = line.split('=', 1)
            kv[k] = v
    return kv


base = read_kv(BASE)
board = read_kv(BOARD)
kv = {}

# 1) Tabandan kalacak anahtarlar: USART6, PI11 (B_USER), eski DMA istekleri, TIM1 zaman tabanı, görev listesi çıkar
drop = re.compile(r'^(Dma\.|USART6|PC6\.|PC7\.|PI11\.|SH\.GPXTI11|NVIC\.DMA2_Stream[16]_|NVIC\.TIM1_UP|VP_SYS_VS_tim1|'
                  r'Mcu\.(IP|Pin)[0-9]+|Mcu\.(IPNb|PinsNb)|FREERTOS\.|ProjectManager\.functionlistsort|SPI2\.)')
for k, v in base.items():
    if not drop.match(k):
        kv[k] = v

# 2) DMA (docs/03 §5)
dma = [
    ('SPI2_RX', 'DMA1_Stream3', 'DMA_PERIPH_TO_MEMORY', 'DMA_NORMAL', 'DMA_PRIORITY_HIGH'),
    ('SPI2_TX', 'DMA1_Stream4', 'DMA_MEMORY_TO_PERIPH', 'DMA_NORMAL', 'DMA_PRIORITY_LOW'),
    ('USART1_RX', 'DMA2_Stream2', 'DMA_PERIPH_TO_MEMORY', 'DMA_CIRCULAR', 'DMA_PRIORITY_HIGH'),
    ('USART1_TX', 'DMA2_Stream7', 'DMA_MEMORY_TO_PERIPH', 'DMA_NORMAL', 'DMA_PRIORITY_LOW'),
]
for i, (req, inst, dirn, mode, prio) in enumerate(dma):
    kv['Dma.Request%d' % i] = req
    p = 'Dma.%s.%d.' % (req, i)
    kv[p + 'Direction'] = dirn
    kv[p + 'FIFOMode'] = 'DMA_FIFOMODE_DISABLE'
    kv[p + 'Instance'] = inst
    kv[p + 'MemDataAlignment'] = 'DMA_MDATAALIGN_BYTE'
    kv[p + 'MemInc'] = 'DMA_MINC_ENABLE'
    kv[p + 'Mode'] = mode
    kv[p + 'PeriphDataAlignment'] = 'DMA_PDATAALIGN_BYTE'
    kv[p + 'PeriphInc'] = 'DMA_PINC_DISABLE'
    kv[p + 'Priority'] = prio
    kv[p + 'RequestParameters'] = 'Instance,Direction,PeriphInc,MemInc,PeriphDataAlignment,MemDataAlignment,Mode,Priority,FIFOMode'
kv['Dma.RequestsNb'] = str(len(dma))

# 3) NVIC (docs/03 §6). Biçim tabandaki FreeRTOS'lu DMA satırının aynısı; yalnız öncelik değişir.
nv = 'true\\:%d\\:0\\:false\\:false\\:true\\:true\\:false\\:true\\:true'
for irq, prio in [('USART1_IRQn', 5), ('DMA2_Stream2_IRQn', 5), ('EXTI9_5_IRQn', 5),
                  ('DMA1_Stream3_IRQn', 6), ('DMA1_Stream4_IRQn', 6), ('DMA2_Stream7_IRQn', 6),
                  ('DMA2D_IRQn', 7), ('LTDC_IRQn', 7)]:
    kv['NVIC.' + irq] = nv % prio
kv['NVIC.TIM6_DAC_IRQn'] = 'true\\:15\\:0\\:false\\:false\\:true\\:false\\:false\\:true\\:true'
kv['NVIC.TimeBase'] = 'TIM6_DAC_IRQn'
kv['NVIC.TimeBaseIP'] = 'TIM6'
kv['VP_SYS_VS_tim6.Mode'] = 'TIM6'
kv['VP_SYS_VS_tim6.Signal'] = 'SYS_VS_tim6'

# 4) USART1 1 Mbaud 8N1 (docs/03 §3), SPI2 H6 ile aynı: mod 3, başlangıç /64 = 844 kHz (yapılandırma <= 1 MHz)
kv['USART1.BaudRate'] = '1000000'
kv['USART1.IPParameters'] = 'VirtualMode-Asynchronous,BaudRate'
kv['SPI2.BaudRatePrescaler'] = 'SPI_BAUDRATEPRESCALER_64'
kv['SPI2.CLKPhase'] = 'SPI_PHASE_2EDGE'
kv['SPI2.CLKPolarity'] = 'SPI_POLARITY_HIGH'
kv['SPI2.CalculateBaudRate'] = '843.75 KBits/s'
kv['SPI2.DataSize'] = 'SPI_DATASIZE_8BIT'
kv['SPI2.Direction'] = 'SPI_DIRECTION_2LINES'
kv['SPI2.IPParameters'] = 'VirtualType,Mode,Direction,CalculateBaudRate,DataSize,CLKPolarity,BaudRatePrescaler,CLKPhase'
kv['SPI2.Mode'] = 'SPI_MODE_MASTER'
kv['SPI2.VirtualType'] = 'VM_MASTER'

# 5) TIM2: 1 MHz serbest sayaç (PSC 107), RNG, DMA2D
kv['TIM2.Prescaler'] = '107'
kv['TIM2.Period'] = '4294967295'
kv['TIM2.IPParameters'] = 'Prescaler,Period'
kv['VP_TIM2_VS_ClockSourceINT.Mode'] = 'Internal'
kv['VP_TIM2_VS_ClockSourceINT.Signal'] = 'TIM2_VS_ClockSourceINT'
kv['VP_RNG_VS_RNG.Mode'] = 'RNG_Activate'
kv['VP_RNG_VS_RNG.Signal'] = 'RNG_VS_RNG'
kv['VP_DMA2D_VS_DMA2D.Mode'] = 'DMA2D_Activate'
kv['VP_DMA2D_VS_DMA2D.Signal'] = 'DMA2D_VS_DMA2D'
kv['DMA2D.ColorMode'] = 'DMA2D_OUTPUT_RGB565'
kv['DMA2D.IPParameters'] = 'ColorMode'

# 6) FMC SDRAM ve LTDC: kart şablonundan (pin, SH, parametre); LCD_DISP / LCD_BL_CTRL başta 0 (docs/10 §1.1)
fmc_ltdc_pins = sorted({k.rsplit('.', 1)[0] for k, v in board.items()
                        if k.endswith('.Signal') and re.match(r'^(FMC_|LTDC_)', v)})
for p in fmc_ltdc_pins:
    for k, v in board.items():
        if k.startswith(p + '.'):
            kv[k] = v
for k, v in board.items():
    if k.startswith('SH.FMC') or k.startswith('FMC.') or k.startswith('LTDC.'):
        kv[k] = v
kv['PI12.GPIOParameters'] = 'GPIO_Label'
kv['PI12.GPIO_Label'] = 'LCD_DISP'
kv['PI12.Locked'] = 'true'
kv['PI12.Signal'] = 'GPIO_Output'
kv['PK3.GPIOParameters'] = 'GPIO_Label'
kv['PK3.GPIO_Label'] = 'LCD_BL_CTRL'
kv['PK3.Locked'] = 'true'
kv['PK3.Signal'] = 'GPIO_Output'

for k in [k for k in kv if k.startswith('RCC.') and (k.endswith('_Value') or k.endswith('_VALUE') or k == 'RCC.FamilyName') and k not in ('RCC.HSE_VALUE', 'RCC.HSI_VALUE', 'RCC.LSE_VALUE', 'RCC.LSI_VALUE', 'RCC.SYSCLKFreq_VALUE')]:
    del kv[k]
kv['RCC.IPParameters'] = ','.join(x for x in kv['RCC.IPParameters'].split(',') if 'RCC.' + x in kv)
# 7) Saat: PLLQ 9 (RNG 48 MHz), PLLSAI N192 R5 /4 = 9,6 MHz piksel saati (docs/03 §3)
kv['RCC.PLLQ'] = '9'
kv['RCC.PLLSAIN'] = '192'
kv['RCC.PLLSAIR'] = '5'
kv['RCC.PLLSAIRDiv'] = 'RCC_PLLSAIDIVR_4'
ipp = kv['RCC.IPParameters'].split(',')
for extra in ['PLLQ', 'PLLSAIN', 'PLLSAIR', 'PLLSAIRDiv']:
    if extra not in ipp:
        ipp.append(extra)
kv['RCC.IPParameters'] = ','.join(ipp)

# 8) Cortex-M7: I/D-cache, MPU bölge 0 varsayılan (H6), bölge 1 SDRAM Normal önbelleksiz XN (docs/03 §4.1)
# Varsayılan bölge 0 (default_mode_Activation) açıkken CubeMX bölge 1'i '_S' adlarıyla okur (CORTEX_M7 IP veri tabanı)
# Bölge 0 maskesi 0x87 -> 0xA7 (H-01, kullanıcı onayı 04.12.2026): 5. alt bölge 0xA0000000-0xBFFFFFFF (FMC yazmaçları)
# varsayılan haritaya (Device) bırakılır; 0x87'de MX_FMC_Init MemManage'e düşüyordu.
r1 = '-Cortex_Memory_Protection_Unit_Region1_Settings_S'
cm = {
    'CPU_ICache': 'Enabled', 'CPU_DCache': 'Enabled', 'MPU_Control': 'MPU_PRIVILEGED_DEFAULT',
    'default_mode_Activation': '1', 'SubRegionDisable_Spec': '0xA7',
    'Enable_S' + r1: 'MPU_REGION_ENABLE', 'Number_Spec' + r1: 'MPU_REGION_NUMBER1', 'BaseAddress_S' + r1: '0xC0000000',
    'Size_S' + r1: 'MPU_REGION_SIZE_8MB', 'SubRegionDisable_S' + r1: '0x0', 'TypeExtField_S' + r1: 'MPU_TEX_LEVEL1',
    'AccessPermission_S' + r1: 'MPU_REGION_FULL_ACCESS', 'DisableExec_S' + r1: 'MPU_INSTRUCTION_ACCESS_DISABLE',
    'IsShareable_S' + r1: 'MPU_ACCESS_NOT_SHAREABLE', 'IsCacheable_S' + r1: 'MPU_ACCESS_NOT_CACHEABLE',
    'IsBufferable_S' + r1: 'MPU_ACCESS_NOT_BUFFERABLE',
}
for k in list(kv):
    if k.startswith('CORTEX_M7.'):
        del kv[k]
for k, v in cm.items():
    kv['CORTEX_M7.' + k] = v
kv['CORTEX_M7.IPParameters'] = ','.join(cm.keys())

# 9) FreeRTOS (docs/05 §5). CMSIS_V2 modunda CubeMX MAX_PRIORITIES=56 ve statik+dinamik tahsisi zorlar.
fr = {
    'configMINIMAL_STACK_SIZE': '256', 'configTOTAL_HEAP_SIZE': '49152',
    'configCHECK_FOR_STACK_OVERFLOW': '2', 'configUSE_MALLOC_FAILED_HOOK': '1', 'configUSE_IDLE_HOOK': '0',
    'configUSE_TICK_HOOK': '0', 'configQUEUE_REGISTRY_SIZE': '8', 'configUSE_TRACE_FACILITY': '1',
    'configMAX_TASK_NAME_LEN': '16', 'INCLUDE_vTaskDelayUntil': '1', 'INCLUDE_vTaskDelay': '1',
    'INCLUDE_uxTaskGetStackHighWaterMark': '1', 'INCLUDE_xTaskGetSchedulerState': '1',
    'INCLUDE_uxTaskPriorityGet': '0', 'INCLUDE_vTaskPrioritySet': '0', 'INCLUDE_vTaskSuspend': '0',
    'INCLUDE_vTaskDelete': '1', 'INCLUDE_xTaskGetCurrentTaskHandle': '1', 'HEAP_NUMBER': '4',
}
for k, v in fr.items():
    kv['FREERTOS.' + k] = v
# CubeMX boş görev listesinde defaultTask'ı yeniden ekler. Görev en düşük CMSIS önceliğinde (osPriorityIdle = 1),
# 128 word, gövdesi App/Src/app.c'de ("As external"): ilk çalışmada kendini siler (vTaskDelete).
kv['FREERTOS.Tasks01'] = 'defaultTask,1,128,StartDefaultTask,As external,NULL,Dynamic,NULL,NULL'
kv['FREERTOS.IPParameters'] = ','.join(['Tasks01'] + list(fr.keys()))

# 10) IMU pinleri (H6 / RTOS_IMU ile aynı; tabanda var), proje yöneticisi
kv['ProjectManager.ProjectFileName'] = 'RTOS_Final_Project.ioc'
kv['ProjectManager.ProjectName'] = 'RTOS_Final_Project'
kv['ProjectManager.DeletePrevious'] = 'false'
kv['ProjectManager.LibraryCopy'] = '1'
kv['ProjectManager.KeepUserCode'] = 'true'
kv['ProjectManager.TargetToolchain'] = 'STM32CubeIDE'
kv['ProjectManager.UnderRoot'] = 'true'

# 11) IP ve pin listeleri
ips = ['CORTEX_M7', 'DMA', 'DMA2D', 'FMC', 'FREERTOS', 'LTDC', 'NVIC', 'RCC', 'RNG', 'SPI2', 'SYS', 'TIM2', 'USART1']
for i, ip in enumerate(ips):
    kv['Mcu.IP%d' % i] = ip
kv['Mcu.IPNb'] = str(len(ips))
pins = ['PA13', 'PA14', 'PH0/OSC_IN', 'PH1/OSC_OUT', 'PA9', 'PB7', 'PI1', 'PB14', 'PB15', 'PI0', 'PG6', 'PI12', 'PK3']
pins += fmc_ltdc_pins
pins += ['VP_DMA2D_VS_DMA2D', 'VP_FREERTOS_VS_CMSIS_V2', 'VP_RNG_VS_RNG', 'VP_SYS_VS_tim6', 'VP_TIM2_VS_ClockSourceINT']
for i, p in enumerate(pins):
    kv['Mcu.Pin%d' % i] = p
kv['Mcu.PinsNb'] = str(len(pins))

with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
    f.write('#MicroXplorer Configuration settings - do not modify\n')
    for k in sorted(kv, key=lambda s: s.lower()):
        f.write(k + '=' + kv[k] + '\n')
print('yazildi', OUT, len(kv), 'anahtar,', len(pins), 'pin,', len(ips), 'IP')
