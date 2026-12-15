import { SlashCommandBuilder } from "discord.js";

export const panelCommandDefinition = new SlashCommandBuilder()
  .setName("panel")
  .setDescription("Abre el panel de música con botones 🎛️")
  .toJSON();
