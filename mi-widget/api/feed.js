// api/feed.js — Función serverless (Vercel, Node 18+)
// Variables de entorno necesarias:
//   NOTION_TOKEN  = secret de tu integración interna de Notion
//   NOTION_DB     = ID de la base de datos del planificador
//   CLIENTS       = {"k7f3x9":"Marca A","p2m8q1":"Marca B"}  (código de link -> valor de la propiedad "Cliente")

const NOTION = "https://api.notion.com/v1";
const HEADERS = {
  Authorization: `Bearer ${process.env.NOTION_TOKEN}`,
  "Notion-Version": "2022-06-28",
  "Content-Type": "application/json",
};

async function notion(path, options = {}) {
  const r = await fetch(NOTION + path, { ...options, headers: HEADERS });
  const j = await r.json();
  if (!r.ok) throw new Error(j.message || `Notion ${r.status}`);
  return j;
}

const plain = (arr) => (arr || []).map((x) => x.plain_text).join("");

// Convierte una página de Notion al formato que usa el widget
function mapPage(pg) {
  const p = pg.properties;
  const estado = p["Estado"];
  const file = p["Imagen"]?.files?.[0];
  return {
    id: pg.id,
    title: plain(p["Nombre"]?.title),
    status: (estado?.status || estado?.select)?.name || "Borrador",
    date: p["Fecha"]?.date?.start || "",
    type: p["Tipo"]?.select?.name || "Foto",
    caption: plain(p["Descripción"]?.rich_text),
    img: file ? file.file?.url || file.external?.url : "",
    pin: !!p["Fijado"]?.checkbox,
    client: p["Cliente"]?.select?.name || "",
  };
}

export default async function handler(req, res) {
  try {
    const clients = JSON.parse(process.env.CLIENTS || "{}");
    const client = clients[req.query.c];
    if (!client) return res.status(401).json({ error: "Link inválido" });

    // ---------- LEER ----------
    if (req.method === "GET") {
      // Comentarios de un post concreto: /api/feed?c=CODIGO&comments=PAGE_ID
      if (req.query.comments) {
        const page = mapPage(await notion(`/pages/${req.query.comments}`));
        if (page.client !== client) return res.status(403).json({ error: "Sin acceso" });
        const c = await notion(`/comments?block_id=${page.id}`);
        const comments = c.results.map((x) => {
          const t = plain(x.rich_text);
          const fromClient = t.startsWith("[Cliente] ");
          return {
            by: fromClient ? "Cliente" : "Agencia",
            t: fromClient ? t.slice(10) : t,
            d: x.created_time.slice(0, 10),
          };
        });
        return res.status(200).json({ comments });
      }

      // Feed completo del cliente
      const r = await notion(`/databases/${process.env.NOTION_DB}/query`, {
        method: "POST",
        body: JSON.stringify({
          page_size: 60,
          filter: { property: "Cliente", select: { equals: client } },
          sorts: [{ property: "Fecha", direction: "descending" }],
        }),
      });
      return res.status(200).json({ posts: r.results.map(mapPage) });
    }

    // ---------- ESCRIBIR (aprobar / pedir cambios / comentar) ----------
    if (req.method === "POST") {
      const { id, action, text } = req.body || {};
      const pg = await notion(`/pages/${id}`);
      if (mapPage(pg).client !== client) return res.status(403).json({ error: "Sin acceso" });

      const nuevoEstado =
        action === "approve" ? "Aprobado" : action === "changes" ? "Cambios solicitados" : null;

      if (nuevoEstado) {
        const tipo = pg.properties["Estado"].type; // "status" o "select"
        await notion(`/pages/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ properties: { Estado: { [tipo]: { name: nuevoEstado } } } }),
        });
      }
      if (text && text.trim()) {
        await notion("/comments", {
          method: "POST",
          body: JSON.stringify({
            parent: { page_id: id },
            rich_text: [{ type: "text", text: { content: "[Cliente] " + text.trim().slice(0, 1900) } }],
          }),
        });
      }
      return res.status(200).json({ ok: true });
    }

    res.status(405).json({ error: "Método no permitido" });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
