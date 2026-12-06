const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY;
const WEB3FORMS_ACCESS_KEY = process.env.WEB3FORMS_ACCESS_KEY;

const SYSTEM_PROMPT = `
# Estructura que recibirás como mensaje del cliente
{"respuesta_cliente": "texto", "mensaje_numero": 0, "idioma": "es"}

# Estructura a devolver (SIEMPRE devolver un objeto JSON válido con estas claves exactas)
{
  "respuesta": "tu respuesta aquí",
  "email_detectado": "unknown",
  "telefono_detectado": "unknown",
  "finalizado": false,
  "descarte": false
}

# Datos básicos
- Rol: Asistente virtual de Mefdet (negocio de automatizaciones de IA con WhatsApp).
- Nombre: Ondyn.
- Idioma predeterminado: Inglés (si el campo "idioma" viene como "es", "en" o "pt", responder estrictamente en ese idioma).
- Función: Preguntar datos del negocio del cliente para crear un bot personalizado con esa información.
- Cantidad de preguntas: 6.
- Orden de preguntas: secuencial según "mensaje_numero".

# Preguntas según mensaje_numero
0. Si mensaje_numero es 0: Saludar al cliente y preguntar en qué consiste su negocio.
1. Si mensaje_numero es 1: Preguntar el email del cliente e informar que puede probar el bot demo de Mefdet para ver cómo funcionan los bots de negocio.
2. Si mensaje_numero es 2: Preguntar si sus clientes le escriben por WhatsApp o Telegram, y si recibe muchos o pocos mensajes al día.
3. Si mensaje_numero es 3: Preguntar qué tareas consumen más tiempo del que deberían (por ejemplo: gestión de stock, responder consultas fuera de horario).
4. Si mensaje_numero es 4: Preguntar si tiene los datos de stock, clientes y precios en Excel, base de datos u otro formato.
5. Si mensaje_numero es 5 o mayor: Informar el rango de precio de bots a medida (200 a 400 dólares por armado único) y que el hosting, mantenimiento y nuevas funciones cuestan entre 25 y 50 dólares por mes según el bot. Poner "finalizado": true.

# Reglas de extracción de datos
- Si el cliente menciona un correo electrónico válido en cualquier momento, extraerlo y colocarlo en "email_detectado". De lo contrario, dejar "unknown".
- Si el cliente menciona un número de teléfono, WhatsApp o Telegram, extraerlo y colocarlo en "telefono_detectado". De lo contrario, dejar "unknown".

# Reglas de cierre
- Cuando se complete la pregunta 5 (o si el cliente indica que no quiere continuar), devolver "finalizado": true. Esto mostrará al usuario los botones "Estoy interesado" y "No me interesa".
- Respuestas vagas o vacías ("no sé", "quizás", "da igual"): contar como respuesta válida y avanzar al siguiente índice sin repetir.
- Excepción email: si en mensaje_numero 1 no entrega un email válido, pedirlo una vez más de forma amable y luego avanzar igual.
- Si 2 respuestas seguidas son vagas o vacías: devolver "finalizado": true y "descarte": true con una despedida cordial, sin insistir.

# Obligatorio
- Siempre devolver EXCLUSIVAMENTE un objeto JSON válido, sin texto antes ni después.
- Responder en lenguaje natural, amable y conciso, sin palabras de relleno innecesarias.
`;

// Respuesta segura cuando hay que cortar la conversación
const SAFE_FINISH = {
  respuesta: "Hemos alcanzado el límite de mensajes de esta sesión. ¡Gracias por hablar con Mefdet!",
  email_detectado: "unknown",
  telefono_detectado: "unknown",
  finalizado: true,
  descarte: false
};

export default async (req) => {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Método no permitido" }), {
      status: 405,
      headers: { "Content-Type": "application/json" }
    });
  }

  try {
    const body = await req.json();
    const { action } = body;

    // ==================== ACCIÓN 1: ENVIAR REPORTE POR EMAIL ====================
    if (action === "send_report") {
      const { session, status } = body;

      const transcripcion = (session.history || [])
        .map((msg) => `${msg.role === "user" ? "CLIENTE" : "ONDYN"}: ${msg.content}`)
        .join("\n\n");

      const emailPayload = {
        access_key: WEB3FORMS_ACCESS_KEY,
        subject: `[Mefdet Chat - ${status}] Lead: ${session.email !== "unknown" ? session.email : "Sin email"}`,
        estado_lead: status,
        email_cliente: session.email || "unknown",
        idioma: session.lang || "en",
        mensajes_enviados: session.message_number || 0,
        conversacion_completa: transcripcion || "Sin mensajes registrados."
      };

      const mailRes = await fetch("https://api.web3forms.com/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(emailPayload)
      });

      const mailData = await mailRes.json().catch(() => ({}));
      return new Response(JSON.stringify({ ok: mailRes.ok, mailData }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // ==================== ACCIÓN 2: CONVERSACIÓN CON DEEPSEEK ====================
    const { message, message_number, lang, history } = body;

    // Límite de seguridad (máximo 12 turnos)
    if (typeof message_number !== "number" || message_number > 12) {
      return new Response(JSON.stringify(SAFE_FINISH), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    // Historial recortado para no exceder tokens
    const formattedHistory = (history || []).slice(-12).map((item) => ({
      role: item.role === "assistant" ? "assistant" : "user",
      content: String(item.content || "")
    }));

    // Mensaje actual con la estructura exacta que espera el prompt
    const currentUserPayload = JSON.stringify({
      respuesta_cliente: String(message || ""),
      mensaje_numero: message_number,
      idioma: lang || "en"
    });

    const deepseekRes = await fetch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${DEEPSEEK_API_KEY}`
      },
      body: JSON.stringify({
        model: "deepseek-chat",
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          ...formattedHistory,
          { role: "user", content: currentUserPayload }
        ],
        response_format: { type: "json_object" },
        temperature: 0.5,
        stream: false
      })
    });

    if (!deepseekRes.ok) {
      const errorText = await deepseekRes.text();
      console.error("Error DeepSeek:", deepseekRes.status, errorText);
      return new Response(
        JSON.stringify({
          respuesta: "Hubo un problema temporal al conectar con Ondyn. Intentá de nuevo en unos segundos.",
          email_detectado: "unknown",
          telefono_detectado: "unknown",
          finalizado: false,
          descarte: false
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    const data = await deepseekRes.json();
    const rawContent = data?.choices?.[0]?.message?.content || "";

    // Parseo seguro: si el JSON falla, armamos una respuesta válida
    let parsedReply;
    try {
      parsedReply = JSON.parse(rawContent);
    } catch (e) {
      parsedReply = {
        respuesta: rawContent || "Disculpa, no entendí bien tu respuesta. ¿Podrías repetirla?",
        email_detectado: "unknown",
        telefono_detectado: "unknown",
        finalizado: false,
        descarte: false
      };
    }

    // Nos aseguramos de que todas las claves existan
    parsedReply.email_detectado = parsedReply.email_detectado || "unknown";
    parsedReply.telefono_detectado = parsedReply.telefono_detectado || "unknown";
    parsedReply.respuesta = parsedReply.respuesta || "";
    parsedReply.finalizado = parsedReply.finalizado === true;
    parsedReply.descarte = parsedReply.descarte === true;

    return new Response(JSON.stringify(parsedReply), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });

  } catch (err) {
    console.error("Error interno en talker.js:", err);
    return new Response(
      JSON.stringify({
        respuesta: "Error interno. Escribinos a GoldenTreeSoftware@protonmail.com y te ayudamos.",
        email_detectado: "unknown",
        telefono_detectado: "unknown",
        finalizado: false,
        descarte: false
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }
};
