import shopPostgres from "../../spec/examples/shop-postgres.schm?raw";
import shopMongo from "../../spec/examples/shop-mongo.schm?raw";
import analytics from "../../spec/examples/analytics.schm?raw";

export const examples: Record<string, string> = {
  "shop-postgres": shopPostgres,
  "shop-mongo": shopMongo,
  analytics,
};
