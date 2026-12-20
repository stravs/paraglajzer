"""Generate the local vector overlay. Run with osmium and shapely installed:
python scripts/geography.py slovenia-latest.osm.pbf
Source: Geofabrik Slovenia extract, © OpenStreetMap contributors (ODbL).
"""
import sys, json, math
from pathlib import Path
import osmium as osm
from shapely import LineString, MultiLineString, line_merge
from collections import defaultdict

src = sys.argv[1]
def xy(lon,lat):
    # Same origin as relief.webp, 10,000 units per zoom-9 tile.
    return (round(((lon+180)/360*512-271.5)*10000),
            round(((1-math.asinh(math.tan(math.radians(lat)))/math.pi)*256-179.5)*10000))

borders=set()
lakes={}
for r in osm.FileProcessor(src,osm.osm.RELATION).with_filter(osm.filter.KeyFilter('ISO3166-1','natural','water')):
    if r.tags.get('ISO3166-1')=='SI':
        borders.update(m.ref for m in r.members if m.type=='w' and m.role=='outer')
    if r.tags.get('natural')=='water' and r.tags.get('name') and r.tags.get('water') not in ('river','stream','pond'):
        for m in r.members:
            if m.type=='w' and m.role=='outer': lakes[m.ref]=str(r.id)
ways=defaultdict(list)
coords={}
for way in osm.FileProcessor(src,osm.osm.WAY):
    if way.id in borders: key='border'
    elif way.id in lakes: key=lakes[way.id]
    elif way.tags.get('highway') in ('motorway','trunk','primary'): key='road'
    elif way.tags.get('waterway')=='river' and way.tags.get('name'): key='river'
    elif way.tags.get('natural')=='water' and way.tags.get('name') and way.is_closed() and len(way.nodes)>20: key='lake'
    else: continue
    ids=[n.ref for n in way.nodes]
    coords.update(dict.fromkeys(ids))
    ways[key].append(ids)
places=[]
for node in osm.FileProcessor(src,osm.osm.NODE).with_filter(osm.filter.IdFilter(list(coords))):
    coords[node.id]=xy(node.location.lon,node.location.lat)
for node in osm.FileProcessor(src,osm.osm.NODE).with_filter(osm.filter.KeyFilter('place','natural')):
    name=node.tags.get('name')
    if not name or len(name)>35: continue
    place=node.tags.get('place')
    elevation=0
    if place in ('city','town','village'):
        rank={'city':0,'town':1,'village':4}[place]
    elif node.tags.get('natural')=='peak':
        try: elevation=int(float(node.tags.get('ele','0')))
        except ValueError: continue
        if elevation<800: continue
        rank=2 if elevation>=1800 else 3
    else: continue
    x,y=xy(node.location.lon,node.location.lat)
    places.append((rank,-elevation,name,x,y))

paths=defaultdict(list)
for key,segments in ways.items():
    lines=[[coords[i] for i in ids if coords[i]] for ids in segments]
    merged=line_merge(MultiLineString([line for line in lines if len(line)>1]))
    for geom in [merged] if isinstance(merged,LineString) else merged.geoms:
        kind='lake' if key.isdigit() else key
        if kind=='lake' and (not geom.is_ring or geom.length<165): continue
        if kind=='river' and geom.length<150: continue
        simple=geom.simplify(6 if kind=='lake' else 12,preserve_topology=False)
        if simple.is_empty: continue
        points=[(int(x),int(y)) for x,y in simple.coords]
        path='M%d %dl'%points[0]+' '.join('%d %d'%(x-a,y-b) for (a,b),(x,y) in zip(points,points[1:]))
        paths[kind].append(path)
data={k:''.join(v) for k,v in paths.items()}
print({k:len(v) for k,v in data.items()})
labels=[]
for rank,neg,name,x,y in sorted(places):
    if any((x-a)**2+(y-b)**2<(180 if rank==4 else 130)**2 for _,a,b,*_ in labels): continue
    labels.append([name,x,y,rank,-neg])
print(len(labels))
data['labels']=[p for p in labels if p[3]<=2]
for name,value in [('geography',data),('places',[p for p in labels if p[3]>2])]:
    Path(f'public/{name}.json').write_text(json.dumps(value,ensure_ascii=False,separators=(',',':')))
