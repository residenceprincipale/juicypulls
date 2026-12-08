// Socket.js
import EventEmitter from 'core/EventEmitter.js'
import fauxServer from './FauxServer.js' // 🆕

// Par défaut, le serveur est sur la machine qui sert la page (localhost en Electron/file://),
// ce qui permet d'ouvrir un écran depuis un autre ordi du réseau. VITE_SERVER_URL force une adresse.
const SERVER_URL = import.meta.env.VITE_SERVER_URL || `ws://${window.location.hostname || 'localhost'}:3001`

export default class Socket extends EventEmitter {
	constructor() {
		super()
		this.name = null
		this.ws = null
		this.connectedViaFaux = false // NEW: track if we're using FauxServer
		this._heldMessages = null
	}

	/**
	 * Garde les messages reçus jusqu'à ce que `promise` soit résolue, puis les rejoue dans l'ordre.
	 * Pour une page qui doit finir de charger avant de pouvoir réagir (ex. écrans score/combi).
	 */
	holdUntil(promise) {
		this._heldMessages = []
		promise.then(() => {
			const messages = this._heldMessages
			this._heldMessages = null
			messages.forEach((messageData) => this._dispatch(messageData))
		})
	}

	_dispatch(messageData) {
		this.trigger(messageData.event, [messageData.data])
		this.trigger('message', [messageData])
	}

	connect(name) {
		this.name = name

		try {
			this.ws = new WebSocket(`${SERVER_URL}?name=${name}`)

			this.ws.onopen = () => {
				this.trigger('open')
			}

			this.ws.onmessage = (messageEvent) => {
				let messageData
				try {
					messageData = JSON.parse(messageEvent.data)
				} catch {
					console.warn(`[Socket] ${this.name}: message ignoré`, messageEvent.data)
					return
				}
				if (this._heldMessages) this._heldMessages.push(messageData)
				else this._dispatch(messageData)
			}

			this.ws.onclose = () => {
				this.trigger('close')
			}

			this.ws.onerror = (err) => {
				console.warn('[Socket] WebSocket error, switching to FauxServer:', err)
				this._fallbackToFaux()
			}
		} catch (err) {
			console.warn('[Socket] WebSocket failed, falling back:', err)
			this._fallbackToFaux()
		}
	}

	disconnect() {
		if (this.connectedViaFaux) {
			// Disconnect from FauxServer
			fauxServer.disconnect(this)
			this.trigger('close')
		} else if (this.ws && this.ws.readyState < 2) {
			// Disconnect WebSocket if still connecting or open
			this.ws.close()
		} else {
			console.warn('[Socket] No active connection to disconnect')
		}
	}

	send({ event, data, receiver }) {
		const message = JSON.stringify({ event, data, receiver })

		if (this.connectedViaFaux) {
			this._onInternalMessage(message)
		} else if (this.ws && this.ws.readyState === WebSocket.OPEN) {
			this.ws.send(message)
		} else {
			console.warn('[Socket] No connection to send')
		}
	}

	_fallbackToFaux() {
		this.connectedViaFaux = true
		fauxServer.connect(this, this.name) // Register the real Socket instance itself
	}

	_onInternalMessage(message) {
		fauxServer.handleMessage(this, message)
	}
}
