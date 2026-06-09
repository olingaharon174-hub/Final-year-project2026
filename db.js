const mysql = require('mysql2/promise');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const bcrypt = require('bcryptjs');
require('dotenv').config();

const dbType = process.env.DB_TYPE || 'sqlite';

let mysqlPool = null;
let sqliteDb = null;

if (dbType === 'mysql') {
  const config = {
    host: process.env.MYSQL_HOST || 'localhost',
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '',
    database: process.env.MYSQL_DATABASE || 'gganda_restaurant',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
  };
  mysqlPool = mysql.createPool(config);
} else {
  const dbPath = path.resolve(process.env.SQLITE_DB_PATH || './database.sqlite');
  sqliteDb = new sqlite3.Database(dbPath, (err) => {
    if (err) {
      console.error('CRITICAL: Failed to connect to SQLite database:', err.message);
    }
  });
  // Prevent database lockups (SQLITE_BUSY) and improve concurrent read/write performance
  sqliteDb.configure('busyTimeout', 10000); // 10 seconds busy timeout
  sqliteDb.serialize(() => {
    sqliteDb.run('PRAGMA journal_mode = WAL;'); // Enable Write-Ahead Logging for high concurrency
    sqliteDb.run('PRAGMA foreign_keys = ON;');   // Enforce foreign key constraints
  });
}

/**
 * Unified database query handler
 * Returns an Array of rows for SELECT
 * Returns { insertId, affectedRows } for INSERT, UPDATE, DELETE
 */
async function query(sql, params = []) {
  if (dbType === 'mysql') {
    try {
      const [result] = await mysqlPool.query(sql, params);
      if (Array.isArray(result)) {
        return result;
      }
      return {
        insertId: result.insertId,
        affectedRows: result.affectedRows
      };
    } catch (err) {
      console.error('MySQL Query Error:', err.message, 'SQL:', sql, 'Params:', params);
      throw err;
    }
  } else {
    return new Promise((resolve, reject) => {
      // Adapt MySQL auto_increment dialect for SQLite
      let adaptedSql = sql
        .replace(/INT AUTO_INCREMENT PRIMARY KEY/gi, 'INTEGER PRIMARY KEY AUTOINCREMENT')
        .replace(/DECIMAL\(\d+,\s*\d+\)/gi, 'NUMERIC')
        .replace(/TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP/gi, 'TIMESTAMP DEFAULT CURRENT_TIMESTAMP');

      const cleanSql = adaptedSql.trim();
      const isSelect = cleanSql.toUpperCase().startsWith('SELECT');

      if (isSelect) {
        sqliteDb.all(cleanSql, params, (err, rows) => {
          if (err) {
            console.error('SQLite Select Error:', err.message, 'SQL:', cleanSql, 'Params:', params);
            return reject(err);
          }
          resolve(rows || []);
        });
      } else {
        sqliteDb.run(cleanSql, params, function(err) {
          if (err) {
            console.error('SQLite Run Error:', err.message, 'SQL:', cleanSql, 'Params:', params);
            return reject(err);
          }
          resolve({
            insertId: this.lastID,
            affectedRows: this.changes
          });
        });
      }
    });
  }
}

const initialMenuItems = [
  // Appetisers
  { item_name: 'Rolex (Chapati + Egg)', unit_price: 12000, category: 'Appetisers' },
  { item_name: 'Chicken Skewers', unit_price: 15000, category: 'Appetisers' },
  { item_name: 'Samosas (Beef, 3pcs)', unit_price: 5000, category: 'Appetisers' },
  
  // Main Meals
  { item_name: 'Matooke with Beef', unit_price: 18000, category: 'Main Meals' },
  { item_name: 'Grilled Fish (Tilapia)', unit_price: 25000, category: 'Main Meals' },
  { item_name: 'Luwombo (Chicken)', unit_price: 22000, category: 'Main Meals' },
  { item_name: 'Rice and Beans', unit_price: 10000, category: 'Main Meals' },
  
  // Side Dishes
  { item_name: 'French Fries', unit_price: 7000, category: 'Side Dishes' },
  { item_name: 'Steamed Cabbage', unit_price: 4000, category: 'Side Dishes' },
  { item_name: 'Chapati (Single)', unit_price: 3000, category: 'Side Dishes' },
  
  // Beverages
  { item_name: 'Soda (300ml)', unit_price: 3000, category: 'Beverages' },
  { item_name: 'Fresh Passion Juice', unit_price: 6000, category: 'Beverages' },
  { item_name: 'Mineral Water', unit_price: 2000, category: 'Beverages' },
  { item_name: 'African Ginger Tea', unit_price: 4000, category: 'Beverages' },
  
  // Desserts
  { item_name: 'Fruit Salad', unit_price: 8000, category: 'Desserts' },
  { item_name: 'Banana Fritters', unit_price: 6000, category: 'Desserts' }
];

/**
 * Creates database tables if they do not exist, and auto-seeds them if empty
 */
async function initDb() {
  if (dbType === 'mysql') {
    try {
      const conn = await mysql.createConnection({
        host: process.env.MYSQL_HOST || 'localhost',
        user: process.env.MYSQL_USER || 'root',
        password: process.env.MYSQL_PASSWORD || ''
      });
      await conn.query(`CREATE DATABASE IF NOT EXISTS \`${process.env.MYSQL_DATABASE || 'gganda_restaurant'}\``);
      await conn.end();
    } catch (err) {
      console.warn('Warning: Could not auto-create MySQL database (ensure server is running and auth is set).', err.message);
    }
  }

  // 1. Customers Table
  await query(`
    CREATE TABLE IF NOT EXISTS customers (
      customer_id INT AUTO_INCREMENT PRIMARY KEY,
      phone_number VARCHAR(15) NULL,
      table_number VARCHAR(5) NOT NULL,
      customer_name VARCHAR(100) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Safely alter existing customer tables to append customer_name if they already exist
  try {
    await query('ALTER TABLE customers ADD COLUMN customer_name VARCHAR(100) NULL');
  } catch (err) {
    // If the column already exists, this query will throw which we can safely ignore
  }

  // 2. Menu Items Table
  await query(`
    CREATE TABLE IF NOT EXISTS menu_items (
      item_id INT AUTO_INCREMENT PRIMARY KEY,
      item_name VARCHAR(100) NOT NULL,
      unit_price DECIMAL(10,2) NOT NULL,
      availability BOOLEAN DEFAULT 1,
      category VARCHAR(50) DEFAULT 'Main',
      image_url VARCHAR(255) NULL
    )
  `);

  // Safely alter existing menu_items table to append image_url if it already exists
  try {
    await query('ALTER TABLE menu_items ADD COLUMN image_url VARCHAR(255) NULL');
  } catch (err) {
    // If the column already exists, this query will throw which we can safely ignore
  }

  // 3. Orders Table
  await query(`
    CREATE TABLE IF NOT EXISTS orders (
      order_id INT AUTO_INCREMENT PRIMARY KEY,
      customer_id INT,
      total_price DECIMAL(10,2) NOT NULL,
      order_status VARCHAR(20) DEFAULT 'Pending',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (customer_id) REFERENCES customers(customer_id)
    )
  `);

  // 4. Order Details Table
  await query(`
    CREATE TABLE IF NOT EXISTS order_details (
      detail_id INT AUTO_INCREMENT PRIMARY KEY,
      order_id INT,
      item_id INT,
      quantity INT NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(order_id) ON DELETE CASCADE,
      FOREIGN KEY (item_id) REFERENCES menu_items(item_id)
    )
  `);

  // 5. Admins Table
  await query(`
    CREATE TABLE IF NOT EXISTS admins (
      admin_id INT AUTO_INCREMENT PRIMARY KEY,
      username VARCHAR(50) UNIQUE NOT NULL,
      password VARCHAR(255) NOT NULL,
      role VARCHAR(20) DEFAULT 'admin'
    )
  `);

  // ==========================================
  // AUTO-SEEDING ROUTINES
  // ==========================================
  
  // Seed Menu items if empty
  const itemCheck = await query('SELECT COUNT(*) as count FROM menu_items');
  if (itemCheck[0].count === 0) {
    console.log('Database empty! Running automatic menu seeding...');
    for (const item of initialMenuItems) {
      await query(
        'INSERT INTO menu_items (item_name, unit_price, availability, category) VALUES (?, ?, 1, ?)',
        [item.item_name, item.unit_price, item.category]
      );
    }
    console.log(`Auto-seeded ${initialMenuItems.length} dishes successfully.`);
  }

  // Seed multi-role accounts if missing
  const kitchenCheck = await query('SELECT COUNT(*) as count FROM admins WHERE role = ?', ['kitchen']);
  if (kitchenCheck[0].count === 0) {
    console.log('Kitchen accounts missing! Running robust multi-role account seeding...');
    const adminHash = await bcrypt.hash('admin123', 10);
    const kitchenHash = await bcrypt.hash('kitchen123', 10);
    const userHash = await bcrypt.hash('user123', 10);

    // Primary admin if missing
    const hasAdmin = await query('SELECT COUNT(*) as count FROM admins WHERE username = ?', ['admin']);
    if (hasAdmin[0].count === 0) {
      await query('INSERT INTO admins (username, password, role) VALUES (?, ?, ?)', ['admin', adminHash, 'admin']);
    }
    const hasAdmin123 = await query('SELECT COUNT(*) as count FROM admins WHERE username = ?', ['admin123']);
    if (hasAdmin123[0].count === 0) {
      await query('INSERT INTO admins (username, password, role) VALUES (?, ?, ?)', ['admin123', adminHash, 'admin']);
    }

    // Kitchen staff
    await query('INSERT INTO admins (username, password, role) VALUES (?, ?, ?)', ['kitchen', kitchenHash, 'kitchen']);
    await query('INSERT INTO admins (username, password, role) VALUES (?, ?, ?)', ['kitchen123', kitchenHash, 'kitchen']);

    // General user/patron
    await query('INSERT INTO admins (username, password, role) VALUES (?, ?, ?)', ['user', userHash, 'user']);
    await query('INSERT INTO admins (username, password, role) VALUES (?, ?, ?)', ['user123', userHash, 'user']);

    console.log('Auto-seeded missing multi-role accounts successfully:');
    console.log(' - Admin: "admin" / "admin123" (Password: "admin123")');
    console.log(' - Kitchen: "kitchen" / "kitchen123" (Password: "kitchen123")');
    console.log(' - User: "user" / "user123" (Password: "user123")');
  }
}

module.exports = {
  query,
  initDb,
  dbType
};
