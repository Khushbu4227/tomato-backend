
const openApiSpec = {
  openapi: "3.0.3",
  info: {
    title: "Tomato Backend API",
    version: "1.0.0",
    description:
      "Food delivery backend with authentication, order management, asynchronous rider dispatch, live tracking and payment webhook processing.",
  },
  servers: [
    {
      url: "http://localhost:3000",
      description: "Local development server",
    },
  ],
  tags: [
    { name: "Health", description: "Server health" },
    { name: "Authentication", description: "User registration and login" },
    { name: "Orders", description: "Order creation and tracking" },
    { name: "Riders", description: "Rider location and delivery offers" },
    { name: "Payments", description: "Payment webhook" },
    { name: "Evaluation", description: "Evaluation actor generation" },
  ],
  paths: {
    "/health": {
      get: {
        tags: ["Health"],
        summary: "Check API health",
        responses: {
          "200": {
            description: "Server is healthy",
          },
        },
      },
    },
    "/api/auth/register": {
      post: {
        tags: ["Authentication"],
        summary: "Register a customer",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["name", "email", "password"],
                properties: {
                  name: { type: "string", minLength: 2, maxLength: 100 },
                  email: { type: "string", format: "email" },
                  phone: { type: "string" },
                  password: { type: "string", minLength: 8, maxLength: 72 },
                },
              },
            },
          },
        },
        responses: {
          "201": { description: "Customer registered" },
          "400": { description: "Validation error" },
          "409": { description: "Email already registered" },
        },
      },
    },
    "/api/auth/login": {
      post: {
        tags: ["Authentication"],
        summary: "Login and receive JWT token",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["email", "password"],
                properties: {
                  email: { type: "string", format: "email" },
                  password: { type: "string" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Login successful" },
          "401": { description: "Invalid credentials" },
        },
      },
    },
    "/api/orders": {
      post: {
        tags: ["Orders"],
        summary: "Create an order",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "Idempotency-Key",
            in: "header",
            required: true,
            schema: { type: "string" },
            description: "Unique key to prevent duplicate orders",
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: [
                  "restaurant_id",
                  "items",
                  "delivery_address",
                  "delivery_latitude",
                  "delivery_longitude",
                ],
                properties: {
                  restaurant_id: { type: "string", format: "uuid" },
                  items: {
                    type: "array",
                    minItems: 1,
                    maxItems: 50,
                    items: {
                      type: "object",
                      required: ["menu_item_id", "quantity"],
                      properties: {
                        menu_item_id: { type: "string", format: "uuid" },
                        quantity: {
                          type: "integer",
                          minimum: 1,
                          maximum: 50,
                        },
                      },
                    },
                  },
                  delivery_address: { type: "string", minLength: 5 },
                  delivery_latitude: {
                    type: "number",
                    minimum: -90,
                    maximum: 90,
                  },
                  delivery_longitude: {
                    type: "number",
                    minimum: -180,
                    maximum: 180,
                  },
                },
              },
            },
          },
        },
        responses: {
          "201": { description: "Order created" },
          "400": { description: "Invalid order data" },
          "401": { description: "Unauthorized" },
          "409": { description: "Idempotency conflict" },
        },
      },
    },
    "/api/orders/{id}/status": {
      post: {
        tags: ["Orders"],
        summary: "Update order status",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["status"],
                properties: {
                  status: {
                    type: "string",
                    enum: [
                      "PLACED",
                      "ACCEPTED",
                      "READY",
                      "PICKED_UP",
                      "DELIVERED",
                      "CANCELLED",
                    ],
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Order status updated" },
          "400": { description: "Invalid status transition" },
          "401": { description: "Unauthorized" },
          "404": { description: "Order not found" },
        },
      },
    },
    "/api/orders/{id}": {
      get: {
        tags: ["Orders"],
        summary: "Get order details",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": { description: "Order details" },
          "401": { description: "Unauthorized" },
          "404": { description: "Order not found" },
        },
      },
    },
    "/api/orders/{id}/track": {
      get: {
        tags: ["Orders"],
        summary: "Stream live rider location and approximate ETA",
        description:
          "Server-Sent Events stream. Tracking updates are sent approximately every 5 seconds. Use an authenticated request.",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": {
            description: "Server-Sent Events tracking stream",
            content: {
              "text/event-stream": {
                schema: { type: "string" },
              },
            },
          },
          "401": { description: "Unauthorized" },
          "404": { description: "Order not found" },
        },
      },
    },
    "/api/riders/{id}/offers": {
      get: {
        tags: ["Riders"],
        summary: "Get pending delivery offers",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": { description: "List of pending offers" },
          "401": { description: "Unauthorized" },
        },
      },
    },
    "/api/riders/{id}/location": {
      post: {
        tags: ["Riders"],
        summary: "Update rider GPS location",
        description: "Rider location pings are expected approximately every 5 seconds.",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                oneOf: [
                  {
                    type: "object",
                    required: ["latitude", "longitude"],
                    properties: {
                      latitude: { type: "number", minimum: -90, maximum: 90 },
                      longitude: {
                        type: "number",
                        minimum: -180,
                        maximum: 180,
                      },
                    },
                  },
                  {
                    type: "object",
                    required: ["lat", "lng"],
                    properties: {
                      lat: { type: "number", minimum: -90, maximum: 90 },
                      lng: { type: "number", minimum: -180, maximum: 180 },
                    },
                  },
                ],
              },
            },
          },
        },
        responses: {
          "200": { description: "Location updated" },
          "401": { description: "Unauthorized" },
          "400": { description: "Invalid coordinates" },
        },
      },
    },
    "/api/riders/{id}/offers/{offerId}/accept": {
      post: {
        tags: ["Riders"],
        summary: "Accept a delivery offer",
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
          {
            name: "offerId",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": { description: "Offer accepted" },
          "401": { description: "Unauthorized" },
          "404": { description: "Offer not found" },
          "409": { description: "Offer unavailable or expired" },
        },
      },
    },
    "/api/payments/webhook": {
      post: {
        tags: ["Payments"],
        summary: "Process payment success webhook",
        description:
          "Requires X-Signature in the format t=UNIX_TIMESTAMP,v1=HMAC_SHA256. The signature is calculated using the timestamp, a dot, and the exact raw request body.",
        parameters: [
          {
            name: "X-Signature",
            in: "header",
            required: true,
            schema: { type: "string" },
            example: "t=1700000000,v1=signature_hex",
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["id", "type", "data"],
                properties: {
                  id: { type: "string" },
                  type: { type: "string", enum: ["payment.succeeded"] },
                  data: {
                    type: "object",
                    required: ["order_id", "amount"],
                    properties: {
                      order_id: { type: "string", format: "uuid" },
                      amount: { type: "number", exclusiveMinimum: 0 },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Payment verified or event already processed" },
          "400": { description: "Invalid webhook payload" },
          "401": { description: "Invalid signature" },
          "404": { description: "Order or payment not found" },
          "409": { description: "Payment conflict" },
        },
      },
    },
    "/api/eval/actors": {
      post: {
        tags: ["Evaluation"],
        summary: "Create evaluation actors",
        description:
          "Available only when ENABLE_EVAL_ACTORS=true. Returns generated JWT tokens. Keep tokens private.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: [
                  "riders",
                  "restaurants",
                  "customers",
                  "near",
                  "rider_capacity",
                ],
                properties: {
                  riders: { type: "integer", minimum: 0, maximum: 500 },
                  restaurants: { type: "integer", minimum: 0, maximum: 500 },
                  customers: { type: "integer", minimum: 0, maximum: 500 },
                  near: {
                    type: "object",
                    required: ["lat", "lng"],
                    properties: {
                      lat: { type: "number", minimum: -90, maximum: 90 },
                      lng: { type: "number", minimum: -180, maximum: 180 },
                    },
                  },
                  rider_capacity: {
                    type: "integer",
                    minimum: 1,
                    maximum: 10,
                  },
                },
              },
            },
          },
        },
        responses: {
          "201": { description: "Evaluation actors created with tokens" },
          "400": { description: "Invalid actor request" },
          "404": { description: "Evaluation endpoint disabled" },
          "503": { description: "Location service unavailable" },
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description: "Enter your JWT token without the Bearer prefix.",
      },
    },
  },
};

export default openApiSpec;
