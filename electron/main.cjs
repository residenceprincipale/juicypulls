const { app, BrowserWindow, screen, dialog } = require('electron')
const { spawn, fork } = require('child_process')
const path = require('path')
const url = require('url')
const fs = require('fs')

const windows = {} // name (main, score, combi) -> BrowserWindow
let serverProcess

// Déterminer si l'application est en mode packagé ou non
const isPackaged = app.isPackaged

// Déterminer le chemin de base de l'application
const getAppPath = () => {
	return isPackaged ? path.join(process.resourcesPath, 'app') : path.join(__dirname, '..')
}

// Amélioration de la gestion des erreurs
function handleError(title, error) {
	console.error(`${title}:`, error)

	// Afficher un dialogue d'erreur uniquement si les fenêtres ne sont pas encore créées
	if (!windows.main || !windows.main.isVisible()) {
		dialog.showErrorBox(title, `${error.message}\n\nVérifiez les logs pour plus de détails.`)
	}
}

function startServer() {
	try {
		const appPath = getAppPath()
		console.log(`Démarrage du serveur depuis: ${appPath}`)

		// Chemin vers le fichier server/index.js
		const serverPath = path.join(appPath, 'server', 'index.js')

		// Vérifier que le fichier serveur existe
		if (!fs.existsSync(serverPath)) {
			throw new Error(`Le fichier serveur n'existe pas: ${serverPath}`)
		}

		// En mode packagé, utilisez le Node.js intégré à Electron plutôt qu'un processus externe
		if (isPackaged) {
			// Utiliser require pour charger le serveur directement
			try {
				console.log('Chargement direct du serveur dans le processus Electron')

				// Sauvegarder le répertoire courant actuel
				const currentDir = process.cwd()

				// Changer temporairement le répertoire courant pour le serveur
				process.chdir(appPath)

				// Importer le module serveur
				const serverModule = require(serverPath)

				// Restaurer le répertoire courant
				process.chdir(currentDir)

				console.log('Serveur démarré avec succès via import direct')

				// Nous n'avons pas de processus enfant à suivre dans ce cas
				serverProcess = {
					kill: () => {
						console.log('Arrêt du serveur intégré')
						// Si le serveur a une méthode de fermeture propre, l'appeler ici
						if (serverModule && typeof serverModule.close === 'function') {
							serverModule.close()
						}
						// Sinon, rien à faire puisque le serveur s'exécute dans le même processus
					},
				}
			} catch (error) {
				console.error('Erreur lors du chargement direct du serveur:', error)

				// Fallback : essayer de démarrer avec fork au lieu de spawn
				console.log('Tentative de démarrage du serveur avec process.fork()')
				serverProcess = fork(serverPath, [], {
					cwd: appPath,
					stdio: 'inherit',
				})

				console.log('Serveur démarré avec fork (fallback)')

				serverProcess.on('error', (err) => {
					handleError('Erreur du serveur', err)
				})

				serverProcess.on('close', (code) => {
					console.log(`Serveur arrêté avec code: ${code}`)
					if (code !== 0 && code !== null) {
						handleError('Arrêt anormal du serveur', new Error(`Code de sortie: ${code}`))
					}
				})
			}
		} else {
			// En développement, utilisez spawn comme avant
			serverProcess = spawn('node', [serverPath], {
				cwd: appPath,
				stdio: 'inherit',
			})

			console.log('Serveur démarré avec spawn (mode développement)')

			serverProcess.on('error', (err) => {
				handleError('Erreur du serveur', err)
			})

			serverProcess.on('close', (code) => {
				console.log(`Serveur arrêté avec code: ${code}`)
				if (code !== 0 && code !== null) {
					handleError('Arrêt anormal du serveur', new Error(`Code de sortie: ${code}`))
				}
			})
		}
	} catch (error) {
		handleError('Erreur au démarrage du serveur', error)
	}
}

/**
 * Pages de l'installation. FLIPETTE_SCREENS choisit lesquelles ouvrir et sur quel écran, dans l'ordre :
 * écran principal (primaire) d'abord, puis les autres de gauche à droite.
 * - défaut : main,score,combi
 * - score et combi inversés : FLIPETTE_SCREENS=main,combi,score
 * - seulement 2 écrans branchés : FLIPETTE_SCREENS=main,score (combi ouverte ailleurs, ex. un autre ordi)
 * Une page sans écran dédié s'ouvre en fenêtre sur l'écran principal.
 */
const PAGES = {
	main: { devPath: '', filePath: 'index.html', ratio: 16 / 10 },
	score: { devPath: 'score/', filePath: 'score/index.html', ratio: 4 / 3 },
	combi: { devPath: 'combi/', filePath: 'combi/index.html', ratio: 4 / 3 },
}

function getScreenNames() {
	const names = (process.env.FLIPETTE_SCREENS || 'main,score,combi')
		.split(',')
		.map((name) => name.trim())
		.filter(Boolean)

	const unknown = names.filter((name) => !PAGES[name])
	if (unknown.length) console.warn(`FLIPETTE_SCREENS: pages inconnues ignorées: ${unknown.join(', ')}`)

	return [...new Set(names.filter((name) => PAGES[name]))]
}

// Écran primaire d'abord, puis les autres triés de gauche à droite (puis de haut en bas)
function getOrderedDisplays() {
	const primaryDisplay = screen.getPrimaryDisplay()
	const others = screen
		.getAllDisplays()
		.filter((display) => display.id !== primaryDisplay.id)
		.sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y)
	return [primaryDisplay, ...others]
}

function createWindows() {
	try {
		const displays = getOrderedDisplays()
		const primaryDisplay = displays[0]
		const names = getScreenNames()

		console.log(`Nombre d'écrans détectés: ${displays.length}`)
		displays.forEach((display, i) => {
			const { x, y, width, height } = display.bounds
			console.log(`Écran ${i}: ${width}x${height} à (${x}, ${y})${i === 0 ? ' - primaire' : ''}`)
		})

		const webPreferences = {
			nodeIntegration: false,
			contextIsolation: true,
			preload: path.join(__dirname, 'preload.js'),
			// Les 3 écrans doivent tourner en continu, même sans focus
			backgroundThrottling: false,
		}

		let windowedCount = 0
		names.forEach((name, i) => {
			const display = displays[i]

			if (display) {
				console.log(`Page ${name} -> écran ${i} (plein écran)`)
				windows[name] = new BrowserWindow({
					webPreferences,
					show: false,
					x: display.bounds.x,
					y: display.bounds.y,
					width: display.bounds.width,
					height: display.bounds.height,
					fullscreen: true,
					autoHideMenuBar: true,
					backgroundColor: '#000000',
				})
			} else {
				// Pas assez d'écrans : fenêtre sur l'écran principal, décalée pour ne pas tout superposer
				const { workArea } = primaryDisplay
				const height = Math.round(workArea.height / 2)
				const width = Math.round(height * PAGES[name].ratio)
				const offset = 40 * windowedCount++
				console.log(`Page ${name} -> fenêtre sur l'écran principal (pas d'écran libre)`)
				windows[name] = new BrowserWindow({
					webPreferences,
					show: false,
					x: workArea.x + offset,
					y: workArea.y + offset,
					width,
					height,
					autoHideMenuBar: true,
					backgroundColor: '#000000',
				})
			}
		})

		// Attendre que le serveur démarre avant de charger les pages
		setTimeout(() => {
			for (const [name, window] of Object.entries(windows)) {
				setupWindowEvents(name, window)
				loadPage(name, window)
			}
		}, 2000)
	} catch (error) {
		handleError('Erreur lors de la création des fenêtres', error)
	}
}

function loadPage(name, window) {
	if (window.isDestroyed()) return

	if (process.env.NODE_ENV === 'development') {
		window.loadURL(`http://localhost:3000/${PAGES[name].devPath}`)
		return
	}

	const filePath = path.join(getAppPath(), 'dist', PAGES[name].filePath)
	if (fs.existsSync(filePath)) {
		console.log(`Chargement de la page ${name}: ${filePath}`)
		window.loadFile(filePath)
	} else {
		handleError(`Page ${name} introuvable`, new Error(`${filePath} n'existe pas. Lancez "pnpm build" d'abord.`))
	}
}

function setupWindowEvents(name, window) {
	const MAX_RELOAD_ATTEMPTS = 2
	let reloadAttempts = 0

	window.once('ready-to-show', () => {
		console.log(`Fenêtre ${name} prête à être affichée`)
		window.show()
	})

	window.webContents.on('did-finish-load', () => {
		reloadAttempts = 0
	})

	window.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
		// ERR_ABORTED est normal lors d'une redirection
		if (errorCode === -3) return

		console.log(`Échec de chargement de la page ${name}: ${errorCode} - ${errorDescription}`)
		if (reloadAttempts < MAX_RELOAD_ATTEMPTS) {
			reloadAttempts++
			console.log(`Nouvelle tentative pour ${name} (${reloadAttempts}/${MAX_RELOAD_ATTEMPTS})…`)
			setTimeout(() => loadPage(name, window), 1000)
		} else {
			handleError(`Échec de chargement de la page ${name}`, new Error(`${errorCode}: ${errorDescription}`))
		}
	})

	// Une page qui plante (ex. contexte WebGL perdu sur un vieux GPU) est rechargée
	window.webContents.on('render-process-gone', (event, details) => {
		console.error(`Page ${name} plantée (${details.reason}), rechargement…`)
		setTimeout(() => loadPage(name, window), 1000)
	})
}

// Linux sur vieux GPU (ex. nouveau sur GeForce 320M) : Chromium peut mettre le pilote sur liste noire
// et basculer WebGL en rendu logiciel, injouable. FLIPETTE_GPU_BLOCKLIST=1 garde la liste noire.
if (process.platform === 'linux' && !process.env.FLIPETTE_GPU_BLOCKLIST) {
	app.commandLine.appendSwitch('ignore-gpu-blocklist')
}

app.whenReady().then(() => {
	try {
		console.log('Application prête à démarrer')
		console.log(`Mode packagé: ${isPackaged ? 'Oui' : 'Non'}`)
		console.log(`Chemin de l'application: ${getAppPath()}`)

		startServer()
		createWindows()

		app.on('activate', function () {
			if (BrowserWindow.getAllWindows().length === 0) createWindows()
		})
	} catch (error) {
		handleError("Erreur au démarrage de l'application", error)
	}
})

app.on('window-all-closed', () => {
	if (process.platform !== 'darwin') {
		app.quit()
	}
})

app.on('will-quit', () => {
	// Arrêter le serveur quand l'application se ferme
	if (serverProcess) {
		serverProcess.kill()
	}
})
