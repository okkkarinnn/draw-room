import { showHome } from './home.ts'
import { showRoom } from './room.ts'

const app = document.getElementById('app')!
const room = /^\/r\/([^/]+)$/.exec(location.pathname)
if (room) showRoom(app, room[1]!)
else showHome(app)
