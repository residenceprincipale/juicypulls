import EventEmitter from 'core/EventEmitter.js'

export default class Time extends EventEmitter {
	constructor() {
		super()

		// Setup
		this.start = performance.now()
		this.current = this.start
		this.elapsed = 0
		this.delta = 16

		// Limite d'images/s (0 = pas de limite). ?fps=30 dans l'URL l'impose à n'importe quelle page.
		this.maxFps = Number(new URLSearchParams(window.location.search).get('fps')) || 0

		requestAnimationFrame(this.tick.bind(this))
	}

	tick(currentTime) {
		requestAnimationFrame(this.tick.bind(this))

		// Petite marge pour ne pas sauter une image sur deux à cause des arrondis de rAF
		if (this.maxFps && currentTime - this.current < 1000 / this.maxFps - 2) return

		this.delta = currentTime - this.current
		this.current = currentTime
		this.elapsed = this.current - this.start

		this.trigger('tick')
	}
}
