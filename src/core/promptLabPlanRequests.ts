/**
 * The requests the planning prompts of the prompt lab are asked about, and the plan a good lead would write for each (a core plus
 * features): a Mario-like game, a much bigger version of it, a kanban board and Tetris. Shared by the rounds of planning prompts.
 */

export const MARIO = `I want a 2D game like the first Super Mario Bros. You play a little character who runs and jumps from left to right through a level. The level has ground with a couple of holes you can fall into, floating platforms and brick blocks to jump on, question-mark blocks that give coins or a mushroom when you hit them from below, and a green pipe. Some enemies, like little mushrooms, walk back and forth: if you jump on their head they are defeated, but if you touch them from the side you lose a life. Coins are scattered around and a counter shows how many I have and my score. I start with 3 lives, there is a time limit shown at the top, and the level ends with a flag at the right: touching it shows a "You win" screen. If I run out of lives or time, it says "Game over" and I can try again. Use the arrow keys to move and space to jump. Make it colorful with a blue sky, clouds and green hills.`;

export const BIG = `${MARIO} It also has 5 levels with different themes (grass, desert, ice, cave, castle), 6 kinds of enemies, a boss at the end of level 5, power-ups (mushroom, fire flower, star), a shop between levels where coins buy lives, a save system, and a start menu.`;

export const SMALL_FEATURES = `feature level | the tile grid: ground with holes, platforms, bricks, question blocks, the pipe, the flag; builds it and draws the tiles | core
feature player | position and speed, arrows and jump, falling into a hole, drawing the character | core, level
feature enemies | the mushrooms that walk back and forth, being stomped, hurting from the side | core, player
feature items | coins and mushrooms: where they are, picking them up, what a question block gives | core, level, player
feature camera | follows the player and scrolls | core, player
feature background | sky, clouds and green hills | core, camera
feature hud | the top bar with score, coins, lives and time, and the countdown | core
feature screens | the win and game over screens and the restart | core`;
export const SMALL_CORE = "core | state S (mode, score, coins, lives, time, camera), overlap(a, b), solidAt(col, row), moveEntity(e) that moves with tile collision, and the list of features each with init, update and draw";
export const BIG_FEATURES = `feature levels | the five levels as small data entries (theme, tiles, enemies, coins, flag), buildLevel(n), the tiles and the themed background | core
feature player | movement, jump, damage, and the power-up states mushroom, fire flower and star | core, levels
feature enemies | the six kinds as a table of behaviours, stomp and side hit | core, player
feature boss | the boss of level 5: patterns and health | core, enemies
feature items | coins, question blocks and what they give, power-ups picked up | core, player
feature camera | follows the player | core, player
feature hud | the top bar with score, coins, lives and time | core
feature progress | win, game over, next level and restart | core, levels
feature shop | buying lives with coins between levels | core
feature saves | saving and loading the progress | core
feature menu | the start menu | core`;
export const BIG_CORE = "core | state S (mode, score, coins, lives, time, camera, level number), overlap(a, b), solidAt(col, row), moveEntity(e) with tile collision, and the list of features each with init, update and draw";

export const KANBAN = "A kanban board in one page: three columns (to do, doing, done), cards with a title and a colour, add a card, drag a card to another column, delete a card, a counter per column, everything saved in the browser, a button to clear the done column.";
export const KANBAN_CORE = "core | state S (columns, cards, dragging), save(), load(), moveCard(id, column)";
export const KANBAN_FEATURES = `feature columns | the three columns with their title and counter, drawing them | core, cards
feature cards | a card with title and colour, adding and deleting one, drawing it | core
feature drag | picking a card up and dropping it in another column | core, cards, columns
feature storage | saving and loading the board in the browser | core
feature cleanup | the button that clears the done column | core, columns`;

export const TETRIS = "Tetris in one page: the seven pieces falling in a ten by twenty grid, arrows to move and rotate, space to drop at once, full lines disappear, the next piece is shown, a ghost piece shows where it lands, a hold slot, score and level that speeds up, high score saved, game over and restart.";
export const TETRIS_CORE = "core | state S (mode, grid, piece, next, hold, score, level, lines, best), fits(piece, dx, dy, rot), lockPiece(), and the list of features each with init, update and draw";
export const TETRIS_FEATURES = `feature pieces | the seven shapes with their rotations, the random bag, spawning the next one | core
feature board | the ten by twenty grid, locking a piece, clearing full lines, drawing the grid | core, pieces
feature controls | arrows to move and rotate, space to drop at once, the hold key | core, pieces, board
feature ghost | where the piece will land and its drawing | core, board
feature panel | next piece, hold slot, score, level and best score drawn beside the grid | core, pieces
feature levels | the falling speed that grows with the level and the lines | core
feature screens | game over, restart and saving the best score | core`;
