// Cliente SQL "cru" (postgres.js) para rotas escritas em SQL direto.
// Separado do cliente do Drizzle porque o Drizzle troca os serializers de json/datas do cliente dele.
import postgres from "postgres";
import { env } from "../env";

export const sql = postgres(env.DATABASE_URL, { max: 5, onnotice: () => {} });
