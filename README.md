# Fluffy

A cosy 3D browser game for mouse and keyboard. You play Fluffy, a small pink cloud creature, whose nine friends are lost on coloured clouds across the sky. Blow, grow, rain on and zap the volumetric clouds to build your way to each of them. Once everyone is together, dance to raise new clouds.

**Play:** https://vimuston.github.io/fluffy/

Built with [three.js](https://threejs.org/). There is no build step.

## Run

Serve the folder over HTTP and open http://localhost:5391:

```powershell
python -m http.server 5391
```

Needs a browser with WebGL2 and an internet connection (three.js loads from a CDN).

## Controls

| Input | Action |
| --- | --- |
| Mouse | Look around (click to capture, Esc to free) |
| Left button | Use the tool |
| Scroll | Zoom |
| `W` `A` `S` `D` | Walk |
| `Space` | Hop (hold while walking to hop along) |
| `Shift` | Hurry |
| `1`–`4` | Blow, Grow cloud, Rain, Lightning; press again for the next size or mode |
| `5` | Dance |
| `M` | Sound on or off |
