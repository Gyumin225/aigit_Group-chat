import sys, io, json, zipfile, re, base64
from pathlib import PurePosixPath
MAX=64*1024*1024
def check(b):
    if not b: raise ValueError()
def name_ok(n):
    return (len(n)<600 and not re.search(r'(^|/)\.|[\\:\x00-\x1f]|private|secret|password|token|api[_-]?key|credential|계좌|비밀번호|\.(pem|key|pfx|db|log|env|p12)$',n,re.I)
        and not n.startswith('/') and not n.endswith('/'))
def archive(data):
    z=zipfile.ZipFile(io.BytesIO(data),metadata_encoding='cp949')
    check(len(z.infolist())<=5000 and sum(i.file_size for i in z.infolist())<=256*1024*1024)
    return z
def image(data):
    check(len(data)<8*1024*1024)
    return base64.b64encode(data).decode('ascii')
def render(data,ext,ids,pg,sheet):
    check(len(data)<=MAX and len(ids)<=5 and 0<=pg<10000 and 0<=sheet<1000)
    result={'trail':[]}
    for idx in ids:
        check(ext=='.zip')
        with archive(data) as z:
            check(0<=idx<len(z.infolist()))
            item=z.infolist()[idx]
            check(name_ok(item.filename) and item.file_size<=MAX and not item.flag_bits&1)
            result['trail'].append(item.filename)
            data=z.read(item)
            ext=PurePosixPath(item.filename).suffix.lower()
    if ext=='.zip':
        with archive(data) as z:
            result['items']=[[i,x.filename,x.file_size] for i,x in enumerate(z.infolist()) if name_ok(x.filename)]
    elif ext=='.pdf':
        import pymupdf
        with pymupdf.open(stream=data,filetype='pdf') as doc:
            check(not doc.needs_pass and pg<len(doc))
            page=doc[pg]
            result['count']=len(doc)
            result['text']=page.get_text('text',sort=True)[:100000]
            scale=min(2,1500/max(page.rect.width,page.rect.height))
            result['image']=image(page.get_pixmap(matrix=pymupdf.Matrix(scale,scale),alpha=False).tobytes('png'))
    elif ext in ['.xlsx','.xlsm']:
        with archive(data): pass
        import openpyxl
        wb=openpyxl.load_workbook(io.BytesIO(data),read_only=True,keep_links=False)
        result['sheets']=wb.sheetnames
        ws=wb.worksheets[sheet]
        result['count']=max(1,((ws.max_row or 1)+49)//50)
        check(pg<result['count'])
        rows=[]
        for i,row in enumerate(ws.iter_rows(min_row=pg*50+1,max_row=(pg+1)*50,max_col=min(ws.max_column or 40,60),values_only=True)):
            cells=['' if x is None else str(x)[:300] for x in row]
            while cells and not cells[-1]: cells.pop()
            if cells: rows.append([pg*50+i+1,*cells])
        result['rows']=rows
        result['cols']=ws.max_column or 0
        wb.close()
    elif ext in ['.png','.jpg','.jpeg','.webp','.gif']:
        from PIL import Image
        im=Image.open(io.BytesIO(data))
        check(im.width*im.height<=24000000)
        im.thumbnail((1800,2400))
        out=io.BytesIO()
        im.convert('RGB').save(out,'PNG')
        result['image']=image(out.getvalue())
    elif ext in ['.md','.txt','.csv','.tsv','.json','.html','.xml','.py','.js','.yaml','.yml','.css','.rst','.sql']:
        try: t=data.decode('utf-8-sig')
        except UnicodeError: t=data.decode('cp949')
        result['text']=t[pg*30000:(pg+1)*30000]
        result['count']=max(1,(len(t)+29999)//30000)
    else: result['unsupported']=True
    return result
try:
    ext,ids,pg,sheet=sys.argv[1:]
    value=render(sys.stdin.buffer.read(MAX+1),ext,[int(i) for i in ids.split(',') if i],int(pg),int(sheet))
    print(json.dumps(value,ensure_ascii=True))
except Exception:
    sys.exit(2)

