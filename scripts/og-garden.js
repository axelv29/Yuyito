// TEMPORAL: renderiza la pradera real de la app a escala entera para sacar la
// captura de og-image.png. Borrar después de generar la imagen.
import { drawGarden } from '/src/render/drawGarden.ts'
import { loadAtlas, loadGroundTile } from '/src/render/sprites.ts'

const params = new URLSearchParams(location.search)
const SIZE = Number(params.get('size') ?? 5)
const SCALE = Number(params.get('scale') ?? 2)

const PLANTING = [
  [[0, 0], 'pino', 4],
  [[3, 0], 'abedul', 5],
  [[2, 1], 'ceibo', 7],
  [[0, 2], 'roble', 7],
  [[4, 2], 'pino', 4],
  [[1, 3], 'abedul', 5],
  [[3, 3], 'roble', 5],
  [[2, 4], 'pino', 3],
]

const trees = PLANTING.filter(([cell]) => cell[0] < SIZE && cell[1] < SIZE).map(
  ([cell, kind, stage], index) => ({
    id: `og-tree-${index}`,
    forestId: 'og',
    sessionId: `og-session-${index}`,
    cell: { col: cell[0], row: cell[1] },
    kind,
    stage,
    state: 'mature',
    requiredFocusMin: 25,
    accumulatedFocusMin: 25,
    createdAt: 0,
  }),
)

const canvas = document.getElementById('c')
canvas.width = 480 * SCALE
canvas.height = 400 * SCALE
const ctx = canvas.getContext('2d')

const [atlas, groundTile] = await Promise.all([loadAtlas(), loadGroundTile(SIZE)])

drawGarden(ctx, { trees, atlas, groundTile, gardenSize: SIZE })
window.__ogReady = true
