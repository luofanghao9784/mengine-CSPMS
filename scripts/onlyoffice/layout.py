"""仅调整本次预览的字体映射和系统台账的打印布局。"""
from pathlib import Path
import re
import sys
from zipfile import ZipFile, ZIP_DEFLATED


def ledger_layout(xml):
    # 只处理本系统导出的四行表头、内联文本台账。保留手工设置的行高。
    if 'topLeftCell="A5"' not in xml or 'ref="B3:' not in xml or '查询范围' not in xml:
        return xml
    widths = {}

    def row(match):
        cells = re.findall(r'<c [^>]*>.*?</c>', match[0], re.S)
        height = 0
        for index, cell in enumerate(cells, 1):
            text = re.sub(r'<[^>]*>', '', cell)
            if len(text) > 160 or text.count('\n') >= 8:
                widths[index] = 90
                height = 408
        if not height:
            return match[0]
        return match[0].replace('>', f' ht="{height}" customHeight="1">', 1)

    xml = re.sub(r'<row r="[0-9]+">.*?</row>', row, xml, flags=re.S)
    for index, width in widths.items():
        prefix = f'<col min="{index}" max="{index}" width="'
        xml = xml.replace(prefix + '52"', prefix + str(width) + '"')
    return xml


source = Path(sys.argv[1])
if source.suffix in ('.docx', '.xlsx', '.pptx'):
    with ZipFile(source) as original, ZipFile('layout.zip', 'w', ZIP_DEFLATED) as preview:
        if sum(entry.file_size for entry in original.infolist()) > 200 * 1024 * 1024:
            raise ValueError('文档解压后过大')
        template = (source.suffix == '.xlsx' and 'xl/workbook.xml' in original.namelist()
                    and 'docProps/core.xml' in original.namelist()
                    and original.read('docProps/core.xml') == (
                        b'<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"/>')
                    and re.search(r'<sheet [^>]*name="[^"]*(?:台账|天气情况统计表)[^"]*"',
                                  original.read('xl/workbook.xml').decode('utf-8', 'replace')))
        for entry in original.infolist():
            data = original.read(entry)
            if entry.filename.endswith('.xml'):
                data = re.sub(rb'((?:w:eastAsia|w:ascii|w:hAnsi|typeface|<name val)=")(?:SimSun|\xe5\xae\x8b\xe4\xbd\x93)"',
                              rb'\1Noto Serif CJK SC"', data)
                # 仅在预览副本中按一页宽度展示台账，长表仍可纵向分页。
                if template and entry.filename == 'xl/worksheets/sheet1.xml' and (
                        b'<pageSetUpPr/>' in data and b'<pageSetup' not in data):
                    data = data.replace(b'<pageSetUpPr/>', b'<pageSetUpPr fitToPage="1"/>')
                    data = re.sub(rb'<pageMargins [^>]*/>',
                                  b'<pageMargins left="0.2" right="0.2" top="0.4" bottom="0.4" header="0" footer="0"/>'
                                  b'<pageSetup paperSize="8" orientation="landscape" fitToWidth="1" fitToHeight="0"/>', data)
                if entry.filename.startswith('xl/worksheets/') and b'topLeftCell="A5"' in data:
                    data = ledger_layout(data.decode('utf-8')).encode('utf-8')
            preview.writestr(entry.filename, data)
    Path('layout.zip').replace(source)
