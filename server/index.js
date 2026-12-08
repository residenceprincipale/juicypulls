import WebSocket, { WebSocketServer } from 'ws'
import { SerialPort, ReadlineParser } from 'serialport'
import os from 'os'

/**
 * Relais WebSocket entre les pages (game, score, combi…) et les deux Arduinos.
 * Les Arduinos sont optionnels : s'ils ne sont pas branchés, le serveur tourne quand même
 * et réessaie de les ouvrir toutes les quelques secondes (branchement à chaud possible).
 *
 * Ports série :
 * - BULBS_PORT / INPUT_PORT (variables d'environnement) forcent un chemin, ex. /dev/serial/by-id/usb-Arduino…
 * - sinon, macOS : les chemins historiques de l'installation
 * - sinon, Linux : détection automatique (ttyACM* = ampoules, ttyUSB* = boîtier d'entrées)
 * - NO_SERIAL=1 désactive complètement les Arduinos
 */

const RETRY_DELAY = 3000

const SERIAL_DEVICES = {
	bulbs: {
		env: 'BULBS_PORT',
		baudRate: 9600,
		macPath: '/dev/cu.usbmodem8401',
		match: (port) => /ttyACM|usbmodem/.test(port.path),
	},
	'input-board': {
		env: 'INPUT_PORT',
		baudRate: 115200,
		macPath: '/dev/cu.usbserial-59140062441',
		match: (port) => /ttyUSB|usbserial/.test(port.path),
	},
}

const socketServer = new WebSocketServer({
	port: process.env.PORT || 3001,
})

const clients = new Map()
const serialPorts = new Map() // name -> SerialPort ouvert

/** Serial */

async function resolveSerialPath(device) {
	if (process.env[device.env]) return process.env[device.env]
	if (process.platform === 'darwin') return device.macPath

	const usedPaths = [...serialPorts.values()].map((port) => port.path)
	const ports = await SerialPort.list()
	return ports.find((port) => device.match(port) && !usedPaths.includes(port.path))?.path
}

function connectSerial(name, device) {
	let hasWarned = false

	const warnOnce = (message) => {
		if (!hasWarned) console.warn(`[serial] ${name}: ${message}`)
		hasWarned = true
	}
	const retry = () => setTimeout(tryOpen, RETRY_DELAY)

	async function tryOpen() {
		let path
		try {
			path = await resolveSerialPath(device)
		} catch (error) {
			console.error(`[serial] ${name}: listing ports failed:`, error.message)
		}

		if (!path) {
			warnOnce('not plugged in, waiting for it…')
			return retry()
		}

		const port = new SerialPort({ path, baudRate: device.baudRate, autoOpen: false })
		port.on('error', (error) => console.error(`[serial] ${name}:`, error.message))

		port.open((error) => {
			if (error) {
				warnOnce(`cannot open ${path} (${error.message}), retrying…`)
				return retry()
			}

			hasWarned = false
			serialPorts.set(name, port)
			console.log(`[serial] ${name}: opened ${path}`)

			if (name === 'input-board') {
				const parser = port.pipe(new ReadlineParser({ delimiter: '\n' }))
				parser.on('data', (data) => handleMessage('input-board', null, data, false))
			}

			port.on('close', () => {
				serialPorts.delete(name)
				warnOnce('disconnected, waiting for it…')
				retry()
			})
		})
	}

	tryOpen()
}

function writeSerial(name, message) {
	const port = serialPorts.get(name)
	if (port?.isOpen) port.write(JSON.stringify(message))
}

if (process.env.NO_SERIAL) {
	console.log('[serial] disabled (NO_SERIAL)')
} else {
	for (const [name, device] of Object.entries(SERIAL_DEVICES)) connectSerial(name, device)
}

/** WebSocket */

function getLocalAddress() {
	for (const addresses of Object.values(os.networkInterfaces())) {
		const address = addresses?.find((a) => a.family === 'IPv4' && !a.internal)
		if (address) return address.address
	}
	return 'localhost'
}

socketServer.on('error', console.error)
socketServer.on('listening', () => {
	console.log(`listening on ws://${getLocalAddress()}:${socketServer.options.port}`)
})

socketServer.on('connection', (socket, client) => {
	const url = new URL(client.url, 'http://localhost')
	const name = url.searchParams.get('name')
	// Une page rechargée se reconnecte souvent avant que son ancienne connexion soit fermée :
	// la plus récente remplace l'ancienne, sinon la page rechargée resterait sans serveur.
	const previous = clients.get(name)
	if (previous) {
		console.log('replacing previous connection: %s', name)
		previous.terminate()
	}

	socket.name = name
	clients.set(name, socket)
	console.log('connected: %s', name)

	socket.on('error', console.error)
	socket.on('close', () => handleDisconnection(name, socket))

	socket.on('message', (message, isBinary) => handleMessage(name, socket, message, isBinary))
})

function handleDisconnection(name, socket) {
	console.log('disconnected: %s', name)
	if (clients.get(name) === socket) clients.delete(name)
}

function sendTo(receiverName, parsedMessage, isBinary, sender) {
	if (receiverName in SERIAL_DEVICES) {
		writeSerial(receiverName, parsedMessage)
		return
	}

	const receiverClient = clients.get(receiverName)
	if (receiverClient?.readyState !== WebSocket.OPEN) {
		console.warn(`Receiver "${receiverName}" not found`)
		if (sender?.readyState === WebSocket.OPEN) {
			sender.send(JSON.stringify({ event: 'error', message: 'receiver not found' }))
		}
		return
	}

	console.log('sending to %s', receiverName, parsedMessage.event, parsedMessage.data)
	receiverClient.send(JSON.stringify(parsedMessage), { binary: isBinary })
}

function handleMessage(name, socket, message, isBinary) {
	let parsedMessage
	try {
		parsedMessage = JSON.parse(message)
	} catch (err) {
		console.error(`Failed to parse message from ${name}:`, err.message)
		return
	}

	console.log('received from %s', name, parsedMessage.event, parsedMessage.data)
	const receiver = parsedMessage.receiver

	if (Array.isArray(receiver)) {
		for (const receiverName of receiver) sendTo(receiverName, parsedMessage, isBinary)
	} else if (receiver) {
		sendTo(receiver, parsedMessage, isBinary, socket)
	} else {
		socketServer.clients.forEach((client) => {
			if (client.readyState !== WebSocket.OPEN || client === socket) return
			client.send(JSON.stringify(parsedMessage), { binary: isBinary })
		})
	}
}
