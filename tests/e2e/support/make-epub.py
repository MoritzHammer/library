# Erzeugt ein kleines EPUB für die Reader-Markierungs-E2E-Tests (Umlaute, Emoji, Wiederholungen).
# Aufruf: python3 make-epub.py <zieldatei.epub>
import sys
import zipfile

CONTAINER = '''<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>'''

OPF = '''<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:uuid:reader-hl-test-1</dc:identifier>
    <dc:title>Markierungstest</dc:title>
    <dc:creator>Testautorin</dc:creator>
    <dc:language>de</dc:language>
  </metadata>
  <manifest>
    <item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/><itemref idref="c2"/></spine>
</package>'''

CH1 = '''<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Eins</title></head><body>
<h1>Kapitel Eins</h1>
<p>Die Brücke über den Fluss 😀 war alt. Der Satz wiederholt sich: Die Brücke trägt noch.</p>
<p>Zweiter Absatz <em>mit Betonung</em> und Umlauten äöü ß.</p>
<ul><li>Punkt eins</li><li>Punkt zwei</li></ul>
</body></html>'''

CH2 = '''<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Zwei</title></head><body>
<h1>Kapitel Zwei</h1>
<p>Noch ein Text ohne Besonderheiten.</p>
</body></html>'''

with zipfile.ZipFile(sys.argv[1], 'w') as z:
    z.writestr(zipfile.ZipInfo('mimetype'), 'application/epub+zip', compress_type=zipfile.ZIP_STORED)
    z.writestr('META-INF/container.xml', CONTAINER)
    z.writestr('OEBPS/content.opf', OPF)
    z.writestr('OEBPS/ch1.xhtml', CH1)
    z.writestr('OEBPS/ch2.xhtml', CH2)
