const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
require('dotenv').config();

const db = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'gganda_restaurant_secret_key_2026';

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// Authentication Middleware
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  
  if (!token) {
    return res.status(401).json({ message: 'Access token required. Please log in.' });
  }
  
  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({ message: 'Token is invalid or expired.' });
    }
    req.user = user;
    next();
  });
}

// ==========================================
// 1. PUBLIC ENDPOINTS (CUSTOMER INTAKE)
// ==========================================

// Get available menu items grouped by category
app.get('/api/menu', async (req, res) => {
  try {
    const items = await db.query(
      'SELECT item_id, item_name, unit_price, category FROM menu_items WHERE availability = 1 ORDER BY category, item_name'
    );
    res.json(items);
  } catch (error) {
    console.error('Error fetching menu:', error);
    res.status(500).json({ message: 'Failed to retrieve menu items.' });
  }
});

// Place a new order
app.post('/api/orders', async (req, res) => {
  const { table_number, phone_number, customer_name, items } = req.body;

  if (!table_number) {
    return res.status(400).json({ message: 'Table number is required.' });
  }
  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ message: 'Order must contain at least one item.' });
  }

  try {
    // 1. Create customer entry
    const customerResult = await db.query(
      'INSERT INTO customers (phone_number, table_number, customer_name) VALUES (?, ?, ?)',
      [phone_number || null, table_number, customer_name || null]
    );
    const customer_id = customerResult.insertId;

    // 2. Fetch prices to calculate total on-server (prevent price tampering)
    const itemIds = items.map(i => i.item_id);
    const placeholders = itemIds.map(() => '?').join(',');
    const menuDbItems = await db.query(
      `SELECT item_id, unit_price FROM menu_items WHERE item_id IN (${placeholders})`,
      itemIds
    );

    const priceMap = {};
    menuDbItems.forEach(item => {
      priceMap[item.item_id] = parseFloat(item.unit_price);
    });

    let total_price = 0;
    const detailsToInsert = [];

    for (const orderItem of items) {
      const price = priceMap[orderItem.item_id];
      if (price === undefined) {
        return res.status(400).json({ message: `Invalid item_id: ${orderItem.item_id}` });
      }
      total_price += price * orderItem.quantity;
      detailsToInsert.push({
        item_id: orderItem.item_id,
        quantity: orderItem.quantity
      });
    }

    // 3. Create order entry (defaults to 'Pending')
    const orderResult = await db.query(
      'INSERT INTO orders (customer_id, total_price, order_status) VALUES (?, ?, ?)',
      [customer_id, total_price, 'Pending']
    );
    const order_id = orderResult.insertId;

    // 4. Create order_details entries
    for (const detail of detailsToInsert) {
      await db.query(
        'INSERT INTO order_details (order_id, item_id, quantity) VALUES (?, ?, ?)',
        [order_id, detail.item_id, detail.quantity]
      );
    }

    res.status(201).json({
      message: 'Order placed successfully!',
      order_id: order_id,
      total_price: total_price
    });
  } catch (error) {
    console.error('Error placing order:', error);
    res.status(500).json({ message: 'Internal server error while placing order.' });
  }
});


// ==========================================
// 2. AUTHENTICATION ENDPOINTS (ADMIN LOGIN)
// ==========================================

// Authenticate Administrator
app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ message: 'Username and password are required.' });
  }

  try {
    const adminRows = await db.query('SELECT * FROM admins WHERE username = ?', [username]);
    if (adminRows.length === 0) {
      return res.status(401).json({ message: 'Invalid username or password.' });
    }

    const admin = adminRows[0];
    const passwordMatch = await bcrypt.compare(password, admin.password);
    if (!passwordMatch) {
      return res.status(401).json({ message: 'Invalid username or password.' });
    }

    // Generate JWT
    const token = jwt.sign(
      { admin_id: admin.admin_id, username: admin.username, role: admin.role },
      JWT_SECRET,
      { expiresIn: '8h' }
    );

    res.json({
      message: 'Login successful!',
      token: token,
      username: admin.username,
      role: admin.role
    });
  } catch (error) {
    console.error('Login Error:', error);
    res.status(500).json({ message: 'Internal server error during login.' });
  }
});


// ==========================================
// 3. ADMIN/KITCHEN ORDERS ENDPOINTS
// ==========================================

// Get all orders with items and customer info
app.get('/api/orders', authenticateToken, async (req, res) => {
  const { status } = req.query;
  try {
    let sql = `
      SELECT o.order_id, o.total_price, o.order_status, o.created_at, o.updated_at,
             c.table_number, c.phone_number, c.customer_name
      FROM orders o
      JOIN customers c ON o.customer_id = c.customer_id
    `;
    const params = [];

    if (status && status !== 'all') {
      sql += ' WHERE o.order_status = ?';
      params.push(status);
    }
    sql += ' ORDER BY o.created_at DESC';

    const orders = await db.query(sql, params);

    // Fetch order details for all retrieved orders
    for (let order of orders) {
      const details = await db.query(`
        SELECT od.quantity, m.item_name, m.unit_price, m.category
        FROM order_details od
        JOIN menu_items m ON od.item_id = m.item_id
        WHERE od.order_id = ?
      `, [order.order_id]);
      order.items = details;
    }

    res.json(orders);
  } catch (error) {
    console.error('Error fetching orders:', error);
    res.status(500).json({ message: 'Failed to retrieve orders.' });
  }
});

// Update an order's status
app.patch('/api/orders/:order_id/status', authenticateToken, async (req, res) => {
  const { order_id } = req.params;
  const { status } = req.body;

  const validStatuses = ['Pending', 'Preparing', 'Ready', 'Completed', 'Cancelled'];
  if (!status || !validStatuses.includes(status)) {
    return res.status(400).json({ message: 'Invalid or missing order status.' });
  }

  try {
    const result = await db.query(
      'UPDATE orders SET order_status = ?, updated_at = CURRENT_TIMESTAMP WHERE order_id = ?',
      [status, order_id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Order not found.' });
    }

    res.json({ message: `Order status updated to "${status}".` });
  } catch (error) {
    console.error('Error updating order status:', error);
    res.status(500).json({ message: 'Failed to update order status.' });
  }
});


// ==========================================
// 4. ADMIN MENU MANAGEMENT (CRUD)
// ==========================================

// Get all menu items (including inactive ones)
app.get('/api/menu/manage', authenticateToken, async (req, res) => {
  try {
    const items = await db.query('SELECT * FROM menu_items ORDER BY category, item_name');
    res.json(items);
  } catch (error) {
    console.error('Error fetching manage menu:', error);
    res.status(500).json({ message: 'Failed to retrieve all menu items.' });
  }
});

// Create menu item
app.post('/api/menu/manage', authenticateToken, async (req, res) => {
  const { item_name, unit_price, availability, category } = req.body;

  if (!item_name || unit_price === undefined) {
    return res.status(400).json({ message: 'Item name and unit price are required.' });
  }

  try {
    const result = await db.query(
      'INSERT INTO menu_items (item_name, unit_price, availability, category) VALUES (?, ?, ?, ?)',
      [item_name, unit_price, availability !== undefined ? availability : 1, category || 'Main Meals']
    );
    res.status(201).json({
      message: 'Menu item created successfully!',
      item_id: result.insertId
    });
  } catch (error) {
    console.error('Error creating menu item:', error);
    res.status(500).json({ message: 'Failed to create menu item.' });
  }
});

// Update menu item
app.put('/api/menu/manage/:item_id', authenticateToken, async (req, res) => {
  const { item_id } = req.params;
  const { item_name, unit_price, availability, category } = req.body;

  if (!item_name || unit_price === undefined) {
    return res.status(400).json({ message: 'Item name and unit price are required.' });
  }

  try {
    const result = await db.query(
      'UPDATE menu_items SET item_name = ?, unit_price = ?, availability = ?, category = ? WHERE item_id = ?',
      [item_name, unit_price, availability, category, item_id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Menu item not found.' });
    }

    res.json({ message: 'Menu item updated successfully.' });
  } catch (error) {
    console.error('Error updating menu item:', error);
    res.status(500).json({ message: 'Failed to update menu item.' });
  }
});

// Delete menu item
app.delete('/api/menu/manage/:item_id', authenticateToken, async (req, res) => {
  const { item_id } = req.params;

  try {
    // Delete references in order_details first if cascading delete is not supported or we want safety
    const result = await db.query('DELETE FROM menu_items WHERE item_id = ?', [item_id]);

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Menu item not found.' });
    }

    res.json({ message: 'Menu item deleted successfully.' });
  } catch (error) {
    console.error('Error deleting menu item:', error);
    res.status(500).json({ message: 'Failed to delete menu item. It may be linked to existing orders.' });
  }
});


// ==========================================
// 5. ADMIN ANALYTICS & REPORTS
// ==========================================

// Get sales analytics
app.get('/api/analytics/sales', authenticateToken, async (req, res) => {
  try {
    // Total lifetime revenue
    const revenueRows = await db.query(
      "SELECT SUM(total_price) as total FROM orders WHERE order_status != 'Cancelled'"
    );
    const totalRevenue = parseFloat(revenueRows[0].total || 0);

    // Total orders count
    const countRows = await db.query('SELECT COUNT(*) as total_orders FROM orders');
    const totalOrders = countRows[0].total_orders;

    // Order counts grouped by status
    const statusRows = await db.query(
      'SELECT order_status, COUNT(*) as count FROM orders GROUP BY order_status'
    );

    // Popular items (sales quantity)
    const popularRows = await db.query(`
      SELECT m.item_name, SUM(od.quantity) as total_quantity, SUM(od.quantity * m.unit_price) as total_sales
      FROM order_details od
      JOIN menu_items m ON od.item_id = m.item_id
      JOIN orders o ON od.order_id = o.order_id
      WHERE o.order_status != 'Cancelled'
      GROUP BY m.item_id, m.item_name
      ORDER BY total_quantity DESC
      LIMIT 10
    `);

    // Daily Sales over the last 15 days
    // Supports MySQL DATE(created_at) and SQLite date(created_at)
    const dailyRows = await db.query(`
      SELECT date(created_at) as sale_date, SUM(total_price) as revenue, COUNT(*) as order_count
      FROM orders
      WHERE order_status != 'Cancelled'
      GROUP BY date(created_at)
      ORDER BY sale_date DESC
      LIMIT 15
    `);

    res.json({
      revenue: totalRevenue,
      total_orders: totalOrders,
      status_breakdown: statusRows,
      popular_items: popularRows,
      daily_sales: dailyRows.reverse()
    });
  } catch (error) {
    console.error('Error fetching sales analytics:', error);
    res.status(500).json({ message: 'Failed to generate sales analytics reports.' });
  }
});


// ==========================================
// SYSTEM STARTUP AND DB ALIGNMENT
// ==========================================

// Launch server
app.listen(PORT, async () => {
  console.log(`\n========================================`);
  console.log(`Gganda Restaurant Ordering Server is Live!`);
  console.log(`Listening on http://localhost:${PORT}`);
  console.log(`Operating in Database Mode: ${db.dbType.toUpperCase()}`);
  console.log(`========================================\n`);
  
  // Ensure tables exist on server boot
  try {
    await db.initDb();
    console.log('Database tables aligned successfully on server boot.');
  } catch (error) {
    console.error('Error initializing database tables on boot:', error.message);
  }
});
