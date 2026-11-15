import sys,json,base64,io,math
from PIL import Image,ImageOps
request=json.load(sys.stdin)
grid=request.get('objectGrid',False)
photos=request['photos'][:12 if grid else 5]
size=160 if grid else 300
indices=[]
images=[]
for index,photo in enumerate(photos):
 try:
  with Image.open(io.BytesIO(base64.b64decode(photo))) as im:
   im=ImageOps.exif_transpose(im).convert('RGB');im.thumbnail((size,size));images.append(im.copy());indices.append(index)
 except Exception: pass
if not images: raise ValueError('No readable reference photos')
cols=min(4 if grid else 3,len(images));sheet=Image.new('RGB',(cols*size,math.ceil(len(images)/cols)*size),(238,240,242))
for i,im in enumerate(images):sheet.paste(im,((i%cols)*size+(size-im.width)//2,(i//cols)*size+(size-im.height)//2))
out=io.BytesIO();sheet.save(out,format='JPEG',quality=85)
json.dump({'data':base64.b64encode(out.getvalue()).decode(),'photo_count':len(images),'width':sheet.width,'height':sheet.height,'columns':cols,'indices':indices},sys.stdout)
