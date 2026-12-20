"""Generate 512px relief tiles from Mapzen Terrain Tiles (skadi, AWS Open Data).
Run python scripts/terrain.py <folder containing N45E013.hgt.gz etc.> with numpy, scipy, Pillow.
The grid uses Web Mercator z11. Each sample is at pixel center, with an extra
margin for gradients so edges have the same shading as the adjacent tile.
"""
import gzip
import sys
from pathlib import Path
import numpy as np
from PIL import Image
from scipy.ndimage import map_coordinates, gaussian_filter

folder = Path(sys.argv[1])
output = Path("public/terrain")
output.mkdir(exist_ok=True)
palette = np.array([[0,246,245,232], [330,239,241,222], [850,199,222,191],
                    [1350,184,207,181], [1900,222,218,206], [2600,247,246,243]])
dem = np.empty((7201,14401), dtype='int16')
for lat in [45,46]:
    for lon in range(13,17):
        with gzip.open(folder / f"N{lat}E{lon:03}.hgt.gz") as source:
            x,y = (lon-13)*3600,(46-lat)*3600
            dem[y:y+3601,x:x+3601] = np.frombuffer(source.read(),dtype='>i2').reshape(3601,3601)

for y in range(721,736):
    for x in range(1098,1120):
        offset = (np.arange(-6,518)+.5)/512
        col = ((x+offset)*360/2048 - 193)*3600
        row = (47 - np.degrees(np.arctan(np.sinh(np.pi*(1-(y+offset)/1024)))))*3600
        z = map_coordinates(dem,np.meshgrid(row,col,indexing='ij'),order=1,output='float32')
        z = np.maximum(0,z)
        smooth = gaussian_filter(z,.75)
        dy,dx = np.gradient(smooth)
        light = 42*np.tanh((dx+dy)/18)
        # Subtle contours every 100 m, fading out on flat ground.
        slope = np.clip(np.hypot(dx,dy),1,18)
        line = np.maximum(0,1-np.abs((smooth+50)%100-50)/slope)
        shade = light - 16*line*np.minimum(1,slope/4)
        rgb = np.stack([np.interp(z,palette[:,0],channel)+shade for channel in palette.T[1:]],axis=-1)
        rgb[z<1] = [173,214,231]
        Image.fromarray(rgb[6:-6,6:-6].clip(0,255).astype('uint8')).save(output/f'{x}-{y}.webp',quality=73)
