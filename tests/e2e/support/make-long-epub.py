# Erzeugt ein EPUB mit unterschiedlich langen Kapiteln und durchnummerierten Sätzen für die Tests zum Weiterlesen.
# Aufruf: python3 make-long-epub.py <zieldatei.epub> <titel> [seitenliste]
# Mit "seitenliste" beginnt Druckseite n bei Satz (n - 1) * 5, also anders als bei gleichmäßiger Verteilung auf 300 Seiten.
import sys
import zipfile

SENTENCES = [10, 20, 400, 30, 200, 600, 40, 300, 100, 300]  # je Kapitel, zusammen 2000
target, title = sys.argv[1:3]
printed = len(sys.argv) > 3

container = '''<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'''
html = '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>%s</body></html>'
chapters, links, n = [], [], 0
for c, count in enumerate(SENTENCES):
    body = ''
    for i in range(count):
        anchor = ''
        if printed and n % 5 == 0:
            page = n // 5 + 1
            anchor = f'<span id="p{page}"></span>'
            links.append(f'<li><a href="c{c}.xhtml#p{page}">{page}</a></li>')
        body += f'{"<p>" if i % 4 == 0 else " "}{anchor}Satz {n:04d} steht genau hier im Text.{"</p>" if i % 4 == 3 or i == count - 1 else ""}'
        n += 1
    chapters.append(html % body)

items = ''.join(f'<item id="c{i}" href="c{i}.xhtml" media-type="application/xhtml+xml"/>' for i in range(len(chapters)))
if printed:
    items += '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
opf = f'''<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:test:{title}</dc:identifier><dc:title>{title}</dc:title>
<dc:creator>Testautorin</dc:creator><dc:language>de</dc:language></metadata><manifest>{items}</manifest>
<spine>{''.join(f'<itemref idref="c{i}"/>' for i in range(len(chapters)))}</spine></package>'''

with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr(zipfile.ZipInfo('mimetype'), 'application/epub+zip', compress_type=zipfile.ZIP_STORED)
    z.writestr('META-INF/container.xml', container)
    z.writestr('OEBPS/content.opf', opf)
    for i, c in enumerate(chapters):
        z.writestr(f'OEBPS/c{i}.xhtml', c)
    if printed:
        z.writestr('OEBPS/nav.xhtml', html % f'<nav epub:type="page-list"><ol>{"".join(links)}</ol></nav>')
