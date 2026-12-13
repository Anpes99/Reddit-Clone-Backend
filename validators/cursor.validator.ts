import Joi from "joi";

export type CreatedAtCursor = { createdAt: Date; id: number };

export const createdAtCursorKeys = {
  createdAt: Joi.date().iso().required(),
  id: Joi.number().integer().min(1).required(),
};

export const createdAtCursorSchema =
  Joi.object<CreatedAtCursor>(createdAtCursorKeys).unknown(false);
