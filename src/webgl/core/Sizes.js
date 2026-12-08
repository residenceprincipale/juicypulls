import EventEmitter from 'core/EventEmitter.js'

// Les écrans de l'installation (cathodiques, ~720p) n'ont pas besoin de plus : on plafonne la hauteur
// de rendu, ce qui soulage beaucoup les vieux GPU. ?res=540 dans l'URL change le plafond.
const MAX_RENDER_HEIGHT = Number(new URLSearchParams(window.location.search).get('res')) || 720

export default class Sizes extends EventEmitter {
	constructor() {
		super()

		// Setup
		this.width = window.innerWidth
		this.height = window.innerHeight
		this.pixelRatio = this.#getPixelRatio()
		this.isMobile = this.#checkIfMobile()

		// Resize event
		addEventListener('resize', () => {
			this.width = window.innerWidth
			this.height = window.innerHeight
			this.pixelRatio = this.#getPixelRatio()
			this.isMobile = this.#checkIfMobile()

			this.trigger('resize')
		})
	}
	#getPixelRatio() {
		return Math.min(devicePixelRatio, 2, MAX_RENDER_HEIGHT / this.height)
	}
	#checkIfMobile() {
		const isMobileUa = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent)
		const isMobileScreen = this.width < 1024
		return isMobileUa || isMobileScreen
	}
}
