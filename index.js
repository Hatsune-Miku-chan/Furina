require('dotenv').config();
const {
    default: makeWASocket,
    useMultiFileAuthState,
    delay,
    DisconnectReason,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore
} = require('@whiskeysockets/baileys');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const fs = require('fs');
const pino = require('pino');
const readline = require('readline');

// --- CONFIGURACIÓN ---
const GEMINI_API_KEY = process.env.GEMINI_API_KEY; // Reemplaza con tu clave real en el archivo .env
const MEMORY_FILE = './memoria_furina.json';
const SESSION_FOLDER = 'sesion';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const question = (text) => new Promise((resolve) => rl.question(text, resolve));

// --- CONFIGURACIÓN DE GEMINI ---
const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);
const model = genAI.getGenerativeModel({
    model: "gemini-1.5-flash",
    systemInstruction: "Eres Furina, que habla español como mexicano. Tienes memoria de lo que hablas con cada usuario."
});

// Cargar memoria local
let memoriaLocal = fs.existsSync(MEMORY_FILE) ? JSON.parse(fs.readFileSync(MEMORY_FILE, 'utf-8')) : {};
const sesionesActivas = {};

async function iniciarFurina() {
    console.log("[🚀] Iniciando Furina Bot...");

    // 1. Gestión de estado mejorada para evitar desvinculaciones
    const { state, saveCreds } = await useMultiFileAuthState(SESSION_FOLDER);
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })),
        },
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false, // Usaremos código de emparejamiento
        browser: ["Ubuntu", "Chrome", "120.0.0"]
    });

    // --- VINCULACIÓN POR CÓDIGO ---
    if (!sock.authState.creds.registered) {
        await delay(9000);
        const numeroInput = await question("📱 Introduce tu número de WhatsApp (ej: 5217719604435): ");
        const numeroLimpio = numeroInput.replace(/[^0-9]/g, '');

        if (numeroLimpio) {
            try {
                const codigo = await sock.requestPairingCode(numeroLimpio);
                console.log("\n=====================================");
                console.log(`✨ TU CÓDIGO DE VINCULACIÓN: ${codigo}`);
                console.log("=====================================");
            } catch (err) {
                console.error("❌ Error al generar código:", err.message);
            }
        }
    }

    // --- EVENTOS ---
    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect } = update;

        if (connection === 'close') {
            const reason = lastDisconnect?.error?.output?.statusCode;
            const debeReconectar = reason !== DisconnectReason.loggedOut;

            console.log(`[🔄] Conexión cerrada. Razón: ${reason}. Reconectando: ${debeReconectar}`);

            if (debeReconectar) {
                iniciarFurina();
            } else {
                console.log("[❌] Sesión finalizada. Borra la carpeta 'sesion' para volver a empezar.");
                process.exit(0);
            }
        } else if (connection === 'open') {
            console.log("\n✅ ¡FURINA CONECTADA EXITOSAMENTE! 🎤✨\n");
        }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        const msg = messages[0];
        if (!msg.message || msg.key.fromMe) return;

        const jid = msg.key.remoteJid;
        const texto = msg.message.conversation ||
                      msg.message.extendedTextMessage?.text ||
                      msg.message.imageMessage?.caption || "";

        if (!texto.trim()) return;

        console.log(`[📩] Mensaje de ${jid}: ${texto}`);

        try {
            if (!sesionesActivas[jid]) {
                sesionesActivas[jid] = model.startChat({ history: memoriaLocal[jid] || [] });
            }

            await sock.sendPresenceUpdate('composing', jid);
            const result = await sesionesActivas[jid].sendMessage(texto);
            const respuesta = result.response.text();

            // Guardar en memoria y disco
            memoriaLocal[jid] = (await sesionesActivas[jid].getHistory()).slice(-20);
            fs.writeFile(MEMORY_FILE, JSON.stringify(memoriaLocal, null, 2), (err) => {
                if (err) console.error("❌ Error al guardar memoria:", err.message);
            });

            await sock.sendMessage(jid, { text: respuesta });
        } catch (e) {
            console.error("❌ Error:", e.message);
        }
    });

}

// --- CIERRE DE SEGURIDAD ---
process.on('SIGINT', async () => {
    console.log("\n[⚠️] Guardando sesión antes de salir...");
    // Nota: saveCreds es accesible dentro de la clausura de los eventos,
    // pero aquí no tenemos acceso directo a sock.
    // Sin embargo, Baileys guarda las credenciales automáticamente en cada evento 'creds.update'.
    process.exit(0);
});

iniciarFurina().catch(err => console.error("❌ Error crítico:", err));
