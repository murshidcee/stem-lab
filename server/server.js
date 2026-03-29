const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const cors = require('cors');

const app = express();

// Middleware
app.use(cors({
  origin: 'https://stem.mcmedia.in',
  credentials: true
}));
app.use(express.json({ limit: '10mb' }));

// Initialize SQLite Database — ABSOLUTE PATH
const dbPath = '/www/wwwroot/stem-lab/server/stem_lab.db';
const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error('Could not connect to database', err);
  } else {
    console.log('Connected to SQLite database');
    createTables();
  }
});

// Create Tables
function createTables() {
  db.serialize(() => {
    db.run(`
      CREATE TABLE IF NOT EXISTS classes (
        id INTEGER PRIMARY KEY,
        name TEXT UNIQUE NOT NULL,
        access_code TEXT NOT NULL
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS groups (
        id INTEGER PRIMARY KEY,
        class_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        FOREIGN KEY (class_id) REFERENCES classes(id)
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS students (
        id INTEGER PRIMARY KEY,
        group_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        FOREIGN KEY (group_id) REFERENCES groups(id)
      )
    `);

    // Ensure scores table has is_absent column
    db.get("PRAGMA table_info(scores)", (err, info) => {
      if (err) return;
      // If info is undefined or null, the table doesn't exist yet — skip.
      if (!info) return;
    
      // Check if 'is_absent' column already exists by looking at all rows.
      // We need to use db.all() to get all columns as an array.
      db.all("PRAGMA table_info(scores)", (err, columns) => {
        if (err) return;
        const hasIsAbsent = columns.some(col => col.name === 'is_absent');
        if (!hasIsAbsent) {
          db.run("ALTER TABLE scores ADD COLUMN is_absent INTEGER DEFAULT 0");
        }
      });
    });

    db.run(`
      CREATE TABLE IF NOT EXISTS scores (
        id INTEGER PRIMARY KEY,
        student_id INTEGER NOT NULL,
        noise_level INTEGER,
        equipment_care INTEGER,
        teamwork INTEGER,
        task_completion INTEGER,
        bonus INTEGER DEFAULT 0,
        date TEXT NOT NULL,
        time TEXT DEFAULT '',
        is_absent INTEGER DEFAULT 0,
        FOREIGN KEY (student_id) REFERENCES students(id)
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS admins (
        id INTEGER PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL
      )
    `);
  });
}

function getPositionBadge(position) {
  if (position === 1) return '🥇';
  if (position === 2) return '🥈';
  if (position === 3) return '🥉';
  return position;
}

// ===== API ROUTES =====

// Class Leaderboard (Callback-based)
app.get('/api/leaderboard/class', (req, res) => {
  db.all(`
    SELECT c.id, c.name, COUNT(s.id) as student_count
    FROM classes c
    LEFT JOIN groups g ON c.id = g.class_id
    LEFT JOIN students s ON g.id = s.group_id
    GROUP BY c.id, c.name
  `, [], (err, classes) => {
    if (err) return res.status(500).json({ error: 'Failed to fetch classes' });

    const leaderboards = [];
    let completed = 0;
    if (classes.length === 0) return res.json([]);

    classes.forEach(cls => {
        db.get(`
          SELECT 
            COALESCE(SUM(s.noise_level + s.equipment_care + s.teamwork + s.task_completion + s.bonus), 0) as total_score,
            COALESCE(AVG(s.noise_level), 0) as avg_noise_level,
            COUNT(s.id) as session_count
          FROM scores s
          LEFT JOIN students st ON s.student_id = st.id
          LEFT JOIN groups g ON st.group_id = g.id
          WHERE g.class_id = ? AND (s.is_absent = 0 OR s.is_absent IS NULL)
        `, [cls.id], (err1, totalScores) => {
        if (err1) totalScores = { total_score: 0, session_count: 0 };

        db.get(`
          SELECT 
            COALESCE(SUM(s.noise_level + s.equipment_care + s.teamwork + s.task_completion + s.bonus), 0) as weekly_score,
            COUNT(s.id) as weekly_sessions
          FROM scores s
          LEFT JOIN students st ON s.student_id = st.id
          LEFT JOIN groups g ON st.group_id = g.id
          WHERE g.class_id = ? 
            AND (s.is_absent = 0 OR s.is_absent IS NULL)
            AND DATE(s.date) >= DATE('now', '-7 days')
        `, [cls.id], (err2, weeklyScores) => {
          if (err2) weeklyScores = { weekly_score: 0, weekly_sessions: 0 };

          const avgScore = cls.student_count > 0 
            ? (totalScores.total_score || 0) / cls.student_count 
            : 0;

          leaderboards.push({
            ...cls,
            total_score: totalScores.total_score || 0,
            weekly_score: weeklyScores.weekly_score || 0,
            average_score: avgScore,
            avg_noise_level: totalScores.avg_noise_level || 0, // ✅ Add this
            position: 0,
            position_badge: '❓'
          });

          completed++;
          if (completed === classes.length) {
            leaderboards.sort((a, b) => {
              // Primary: higher average_score = better
              if (b.average_score !== a.average_score) {
                return b.average_score - a.average_score;
              }
              // Secondary: higher avg_noise_level = better (quieter class)
              if (b.avg_noise_level !== a.avg_noise_level) {
                return b.avg_noise_level - a.avg_noise_level;
              }
              // Tertiary: fallback to total_score
              return b.total_score - a.total_score;
            });
            leaderboards.forEach((item, index) => {
              item.position = index + 1;
              item.position_badge = getPositionBadge(index + 1);
            });
            res.json(leaderboards);
          }
        });
      });
    });
  });
});

// Group Leaderboard
app.get('/api/leaderboard/group', (req, res) => {
  db.all(`
    SELECT 
      g.id,
      g.name,
      c.name as class_name,
      c.id as class_id,
      COALESCE(SUM(sc.noise_level + sc.equipment_care + sc.teamwork + sc.task_completion + sc.bonus), 0) as total_score,
      COUNT(DISTINCT st.id) as student_count,
      CASE 
        WHEN COUNT(DISTINCT st.id) > 0 
        THEN ROUND(COALESCE(SUM(sc.noise_level + sc.equipment_care + sc.teamwork + sc.task_completion + sc.bonus), 0) * 1.0 / COUNT(DISTINCT st.id), 2)
        ELSE 0 
      END as average_score
    FROM groups g
    JOIN classes c ON g.class_id = c.id
    LEFT JOIN students st ON g.id = st.group_id
    LEFT JOIN scores sc ON st.id = sc.student_id
    GROUP BY g.id, g.name, c.name, c.id
    ORDER BY average_score DESC
  `, [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    const result = rows.map((row, index) => ({
      ...row,
      position: index + 1,
      position_badge: index === 0 ? '🥇' : index === 1 ? '🥈' : index === 2 ? '🥉' : (index + 1)
    }));
    res.json(result);
  });
});

// Student Leaderboard
app.get('/api/leaderboard/student', (req, res) => {
  db.all(`
    SELECT 
      st.name as student_name,
      g.name as group_name,
      c.name as class_name,
      COALESCE(SUM(sc.noise_level + sc.equipment_care + sc.teamwork + sc.task_completion + sc.bonus), 0) as total_score,
      COUNT(sc.id) as session_count
    FROM students st
    JOIN groups g ON st.group_id = g.id
    JOIN classes c ON g.class_id = c.id
    LEFT JOIN scores sc ON st.id = sc.student_id
    GROUP BY st.id, st.name, g.name, c.name
    ORDER BY total_score DESC
    LIMIT 50
  `, [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    const result = rows.map((row, index) => ({
      ...row,
      position: index + 1,
      position_badge: index === 0 ? '🥇' : index === 1 ? '🥈' : index === 2 ? '🥉' : (index + 1)
    }));
    res.json(result);
  });
});

// Classes CRUD
app.get('/api/classes', (req, res) => {
  db.all('SELECT id, name, access_code FROM classes ORDER BY name', [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

app.post('/api/classes', (req, res) => {
  const { name, accessCode } = req.body;
  if (!name || !accessCode) {
    return res.status(400).json({ error: 'Class name and access code are required' });
  }
  db.run(
    `INSERT INTO classes (name, access_code) VALUES (?, ?)`,
    [name.trim(), accessCode.trim()],
    function (err) {
      if (err) {
        if (err.message.includes('UNIQUE constraint failed')) {
          return res.status(400).json({ error: 'Class name already exists' });
        }
        return res.status(500).json({ error: err.message });
      }
      res.json({ 
        success: true, 
        message: 'Class created successfully',
        classId: this.lastID,
        name: name.trim(),
        access_code: accessCode.trim()
      });
    }
  );
});

app.put('/api/classes/:classId', (req, res) => {
  const { classId } = req.params;
  const { name, accessCode } = req.body;
  if (!name || name.trim() === '') {
    return res.status(400).json({ error: 'Class name cannot be empty' });
  }
  db.run(
    `UPDATE classes SET name = ?, access_code = ? WHERE id = ?`,
    [name.trim(), accessCode.trim(), classId],
    function (err) {
      if (err) {
        if (err.message.includes('UNIQUE constraint failed')) {
          return res.status(400).json({ error: 'Class name already exists' });
        }
        return res.status(500).json({ error: err.message });
      }
      if (this.changes === 0) {
        return res.status(404).json({ error: 'Class not found' });
      }
      res.json({ 
        success: true, 
        message: 'Class updated successfully',
        classId: classId,
        name: name.trim(),
        access_code: accessCode.trim()
      });
    }
  );
});

app.delete('/api/classes/:classId', (req, res) => {
  const { classId } = req.params;
  db.get(`SELECT COUNT(*) as count FROM groups WHERE class_id = ?`, [classId], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    if (row.count > 0) {
      return res.status(400).json({ 
        error: 'Cannot delete class with groups/students. Delete groups first.' 
      });
    }
    db.run(`DELETE FROM classes WHERE id = ?`, [classId], function(err) {
      if (err) return res.status(500).json({ error: err.message });
      if (this.changes === 0) {
        return res.status(404).json({ error: 'Class not found' });
      }
      res.json({ 
        success: true, 
        message: 'Class deleted successfully',
        deletedId: classId
      });
    });
  });
});

// Bulk Scores (Callback-based)
app.post('/api/bulk-scores', (req, res) => {
  const { scores, date } = req.body;
  if (!scores || scores.length === 0) {
    return res.status(400).json({ error: 'No scores provided' });
  }

  let successCount = 0;
  let errorCount = 0;
  let processed = 0;

  const processScore = (score, callback) => {
    db.get(
      'SELECT id FROM scores WHERE student_id = ? AND DATE(date) = ?',
      [score.studentId, date],
      (err, existing) => {
        if (err) {
          errorCount++;
          return callback();
        }

        const isAbsent = score.is_absent ? 1 : 0;
        if (existing) {
          db.run(`
            UPDATE scores 
            SET noise_level = ?, equipment_care = ?, teamwork = ?, task_completion = ?, bonus = ?, is_absent = ?
            WHERE id = ?
          `, [
            score.noise_level,
            score.equipment_care,
            score.teamwork,
            score.task_completion,
            score.bonus,
            isAbsent,
            existing.id
          ], (err) => {
            if (err) errorCount++;
            else successCount++;
            callback();
          });
        } else {
          db.run(`
            INSERT INTO scores (student_id, noise_level, equipment_care, teamwork, task_completion, bonus, date, is_absent)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `, [
            score.studentId,
            score.noise_level,
            score.equipment_care,
            score.teamwork,
            score.task_completion,
            score.bonus,
            date,
            isAbsent
          ], (err) => {
            if (err) errorCount++;
            else successCount++;
            callback();
          });
        }
      }
    );
  };

  const processNext = () => {
    if (processed >= scores.length) {
      return res.json({
        success: true,
        successCount,
        errorCount,
        errors: []
      });
    }
    processScore(scores[processed], () => {
      processed++;
      processNext();
    });
  };

  processNext();
});

// Scores by Class & Date (Callback-based)
app.get('/api/scores/:classId/:date', (req, res) => {
  const { classId, date } = req.params;
  
  db.all('SELECT id FROM groups WHERE class_id = ?', [classId], (err, groups) => {
    if (err) return res.status(500).json({ error: 'Failed to fetch groups' });
    
    const groupIds = groups.map(g => g.id);
    if (groupIds.length === 0) return res.json([]);
    
    db.all(`
      SELECT s.id, s.name, g.name as group_name 
      FROM students s 
      JOIN groups g ON s.group_id = g.id 
      WHERE g.class_id = ?
    `, [classId], (err, students) => {
      if (err) return res.status(500).json({ error: 'Failed to fetch students' });
      
      const placeholders = students.map(() => '?').join(',');
      db.all(`
        SELECT student_id, noise_level, equipment_care, teamwork, task_completion, bonus, is_absent
        FROM scores 
        WHERE DATE(date) = ? AND student_id IN (${placeholders})
      `, [date, ...students.map(s => s.id)], (err, existingScores) => {
        if (err) return res.status(500).json({ error: 'Failed to fetch scores' });
        
        const scoresMap = {};
        existingScores.forEach(score => {
          scoresMap[score.student_id] = score;
        });
        
        const result = students.map(student => {
          const score = scoresMap[student.id] || {
            noise_level: 5,
            equipment_care: 5,
            teamwork: 5,
            task_completion: 5,
            bonus: 0,
            is_absent: 0
          };
          return {
            ...student,
            ...score,
            is_absent: Boolean(score.is_absent)
          };
        });
        
        res.json(result);
      });
    });
  });
});

// Other routes (groups, students, admin, etc.) — keep as is (already callback-based)

// Admin Login
app.post('/api/admin/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password required' });
  }
  db.get(`SELECT id, username FROM admins WHERE username = ? AND password = ?`, [username, password], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!row) return res.status(401).json({ error: 'Invalid username or password' });
    res.json({ success: true, adminId: row.id, username: row.username });
  });
});

// Super Admin Reset
app.post('/api/super/reset-scores', (req, res) => {
  const { username, password } = req.body;
  if (username !== 'superadmin' || password !== 'reset2025!') {
    return res.status(403).json({ error: 'Super admin access denied' });
  }
  db.run(`DELETE FROM scores`, function(err) {
    if (err) {
      console.error('Reset scores error:', err);
      return res.status(500).json({ error: 'Failed to reset scores' });
    }
    res.json({ 
      success: true, 
      message: '✅ All scores have been reset successfully!',
      deletedCount: this.changes
    });
  });
});

// Verify Access Code
app.post('/api/verify-access-code', (req, res) => {
  const { className, accessCode } = req.body;
  if (!className || !accessCode) {
    return res.status(400).json({ error: 'Class name and access code are required' });
  }
  db.get(`SELECT id, name, access_code FROM classes WHERE name = ?`, [className], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!row) return res.status(404).json({ error: 'Class not found' });
    if (row.access_code === accessCode) {
      res.json({ success: true, classId: row.id, className: row.name });
    } else {
      res.status(401).json({ error: 'Invalid access code' });
    }
  });
});


// Get full-mark achievers for the current week
app.get('/api/full-mark-achievers', (req, res) => {
  const startOfWeek = new Date();
  startOfWeek.setDate(startOfWeek.getDate() - ((startOfWeek.getDay() + 6) % 7)); // Sunday
  const startDate = startOfWeek.toISOString().split('T')[0];

  db.all(`
    SELECT 
      st.name as student_name,
      g.name as group_name,
      c.name as class_name,
      sc.date
    FROM scores sc
    JOIN students st ON sc.student_id = st.id
    JOIN groups g ON st.group_id = g.id
    JOIN classes c ON g.class_id = c.id
    WHERE 
      sc.date >= ?
      AND (sc.noise_level + sc.equipment_care + sc.teamwork + sc.task_completion + sc.bonus) = 22
      AND (sc.is_absent = 0 OR sc.is_absent IS NULL)
    ORDER BY sc.date DESC, sc.id DESC
    LIMIT 10
  `, [startDate], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});



// Delete all scores for a class on a specific date
app.delete('/api/scores/class/:classId/date/:date', (req, res) => {
  const { classId, date } = req.params;

  // First, get all student IDs in the class
  db.all(`
    SELECT s.id 
    FROM students s
    JOIN groups g ON s.group_id = g.id
    WHERE g.class_id = ?
  `, [classId], (err, students) => {
    if (err) return res.status(500).json({ error: err.message });
    if (students.length === 0) {
      return res.json({ success: true, deletedCount: 0 });
    }

    const studentIds = students.map(s => s.id);
    const placeholders = studentIds.map(() => '?').join(',');

    db.run(`
      DELETE FROM scores 
      WHERE student_id IN (${placeholders}) AND DATE(date) = ?
    `, [...studentIds, date], function(err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ 
        success: true, 
        message: `✅ Deleted ${this.changes} scores for class ${classId} on ${date}`,
        deletedCount: this.changes 
      });
    });
  });
});


// Groups
app.get('/api/groups/:classId', (req, res) => {
  const { classId } = req.params;
  db.all(`SELECT id, name FROM groups WHERE class_id = ?`, [classId], (err, groups) => {
    if (err) return res.status(500).json({ error: err.message });
    if (groups.length === 0) return res.json([]);
    
    const groupPromises = groups.map(group => {
      return new Promise((resolve, reject) => {
        db.all(`SELECT id, name FROM students WHERE group_id = ?`, [group.id], (err, students) => {
          if (err) return reject(err);
          
          const studentPromises = students.map(student => {
            return new Promise((resolveStudent) => {
              db.get(`
                SELECT noise_level, equipment_care, teamwork, task_completion, bonus, date
                FROM scores 
                WHERE student_id = ?
                ORDER BY date DESC, id DESC
                LIMIT 1
              `, [student.id], (err, latestScore) => {
                if (err) {
                  resolveStudent({ 
                    ...student, 
                    noise_level: 0, 
                    equipment_care: 0, 
                    teamwork: 0, 
                    task_completion: 0, 
                    bonus: 0, 
                    date: null 
                  });
                } else {
                  if (!latestScore) {
                    resolveStudent({ 
                      ...student, 
                      noise_level: 0, 
                      equipment_care: 0, 
                      teamwork: 0, 
                      task_completion: 0, 
                      bonus: 0, 
                      date: null 
                    });
                  } else {
                    resolveStudent({ ...student, ...latestScore });
                  }
                }
              });
            });
          });
          
          Promise.all(studentPromises)
            .then(studentsWithScores => {
              let totalScore = 0;
              studentsWithScores.forEach(s => {
                if (s.noise_level !== undefined) {
                  totalScore += s.noise_level + s.equipment_care + s.teamwork + s.task_completion + s.bonus;
                }
              });
              const avgScore = studentsWithScores.length > 0 ? totalScore / studentsWithScores.length : 0;
              
              resolve({ 
                ...group, 
                students: studentsWithScores, 
                totalScore: totalScore,
                studentCount: studentsWithScores.length,
                average_score: avgScore
              });
            })
            .catch(reject);
        });
      });
    });
    
    Promise.all(groupPromises)
      .then(results => {
        const sortedResults = results.sort((a, b) => b.totalScore - a.totalScore);
        const positionedResults = sortedResults.map((group, index) => ({
          ...group,
          position: index + 1,
          position_badge: index === 0 ? '🥇' : index === 1 ? '🥈' : index === 2 ? '🥉' : (index + 1)
        }));
        res.json(positionedResults);
      })
      .catch(err => res.status(500).json({ error: err.message }));
  });
});

// Students
app.get('/api/students/:groupId', (req, res) => {
  const { groupId } = req.params;
  db.all(`
    SELECT 
      s.id, 
      s.name,
      COALESCE(sc.noise_level, 0) as noise_level,
      COALESCE(sc.equipment_care, 0) as equipment_care,
      COALESCE(sc.teamwork, 0) as teamwork,
      COALESCE(sc.task_completion, 0) as task_completion,
      COALESCE(sc.bonus, 0) as bonus,
      sc.date
    FROM students s
    LEFT JOIN (
      SELECT student_id, noise_level, equipment_care, teamwork, task_completion, bonus, date,
             ROW_NUMBER() OVER (PARTITION BY student_id ORDER BY date DESC, id DESC) as rn
      FROM scores
    ) sc ON s.id = sc.student_id AND sc.rn = 1
    WHERE s.group_id = ?
    ORDER BY 
      (COALESCE(sc.noise_level, 0) + COALESCE(sc.equipment_care, 0) + 
       COALESCE(sc.teamwork, 0) + COALESCE(sc.task_completion, 0) + COALESCE(sc.bonus, 0)) DESC,
      s.name ASC
  `, [groupId], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });

    const studentsWithBadges = rows.map(student => {
      const badges = [];
      if (student.noise_level >= 4) badges.push({ name: "🧘 Chill Master", icon: "🧘", score: student.noise_level, category: "Discipline" });
      if (student.equipment_care >= 4) badges.push({ name: "⚙️ Glitch Fixer", icon: "⚙️", score: student.equipment_care, category: "Equipment Care" });
      if (student.teamwork >= 4) badges.push({ name: "🤝 Squad Boss", icon: "🤝", score: student.teamwork, category: "Teamwork" });
      if (student.task_completion >= 4) badges.push({ name: "✅ Checklist King", icon: "✅", score: student.task_completion, category: "Task Completion" });
      return { ...student, badges };
    });

    res.json(studentsWithBadges);
  });
});

// Import Students
app.post('/api/import-students', (req, res) => {
  const { groupId, studentNames } = req.body;
  if (!groupId || !Array.isArray(studentNames) || studentNames.length === 0) {
    return res.status(400).json({ error: 'Group ID and student names are required' });
  }
  let count = 0;
  studentNames.filter(name => name.trim()).forEach(name => {
    db.run(`INSERT INTO students (name, group_id) VALUES (?, ?)`, [name.trim(), groupId], () => count++);
  });
  setTimeout(() => res.json({ success: true, count }), 500);
});

// Groups CRUD
app.post('/api/groups', (req, res) => {
  const { classId, groupName } = req.body;
  if (!classId || !groupName) {
    return res.status(400).json({ error: 'classId and groupName are required' });
  }
  db.run(
    `INSERT INTO groups (name, class_id) VALUES (?, ?)`,
    [groupName, classId],
    function (err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ 
        success: true, 
        message: 'Group created successfully',
        groupId: this.lastID,
        groupName: groupName
      });
    }
  );
});

app.put('/api/groups/:groupId', (req, res) => {
  const { groupId } = req.params;
  const { name } = req.body;
  if (!name || name.trim() === '') {
    return res.status(400).json({ error: 'Group name cannot be empty' });
  }
  db.run(
    `UPDATE groups SET name = ? WHERE id = ?`,
    [name.trim(), groupId],
    function (err) {
      if (err) return res.status(500).json({ error: err.message });
      if (this.changes === 0) {
        return res.status(404).json({ error: 'Group not found' });
      }
      res.json({ 
        success: true, 
        message: 'Group name updated successfully',
        groupId: groupId,
        name: name.trim()
      });
    }
  );
});

// Students CRUD
app.put('/api/students/:studentId', (req, res) => {
  const { studentId } = req.params;
  const { name } = req.body;
  if (!name || name.trim() === '') {
    return res.status(400).json({ error: 'Student name cannot be empty' });
  }
  db.run(
    `UPDATE students SET name = ? WHERE id = ?`,
    [name.trim(), studentId],
    function (err) {
      if (err) return res.status(500).json({ error: err.message });
      if (this.changes === 0) {
        return res.status(404).json({ error: 'Student not found' });
      }
      res.json({ 
        success: true, 
        message: 'Student name updated successfully',
        studentId: studentId,
        name: name.trim()
      });
    }
  );
});

app.delete('/api/students/:studentId', (req, res) => {
  const { studentId } = req.params;
  db.run(`DELETE FROM scores WHERE student_id = ?`, [studentId], (err) => {
    if (err) {
      return res.status(500).json({ error: 'Failed to delete scores: ' + err.message });
    }
    db.run(`DELETE FROM students WHERE id = ?`, [studentId], function(err) {
      if (err) {
        return res.status(500).json({ error: 'Failed to delete student: ' + err.message });
      }
      if (this.changes === 0) {
        return res.status(404).json({ error: 'Student not found' });
      }
      res.json({ 
        success: true, 
        message: 'Student deleted successfully',
        deletedId: studentId
      });
    });
  });
});

app.delete('/api/groups/:groupId', (req, res) => {
  const { groupId } = req.params;
  db.run(`DELETE FROM students WHERE group_id = ?`, [groupId], (err) => {
    if (err) {
      console.error('Error deleting students:', err.message);
      return res.status(500).json({ error: 'Failed to delete students' });
    }
    db.run(`DELETE FROM groups WHERE id = ?`, [groupId], function(err) {
      if (err) {
        console.error('Error deleting group:', err.message);
        return res.status(500).json({ error: 'Failed to delete group' });
      }
      if (this.changes === 0) {
        return res.status(404).json({ error: 'Group not found' });
      }
      res.json({ 
        success: true, 
        message: 'Group and all students deleted successfully',
        deletedGroupId: groupId,
        deletedStudents: this.changes
      });
    });
  });
});

// Move Student to New Group
app.post('/api/students/:studentId/move', (req, res) => {
  const { studentId } = req.params;
  const { newGroupId } = req.body;

  if (!newGroupId) {
    return res.status(400).json({ error: 'New group ID is required' });
  }

  // First, verify the student exists
  db.get(`SELECT id FROM students WHERE id = ?`, [studentId], (err, student) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!student) return res.status(404).json({ error: 'Student not found' });

    // Verify the new group exists
    db.get(`SELECT id FROM groups WHERE id = ?`, [newGroupId], (err, group) => {
      if (err) return res.status(500).json({ error: err.message });
      if (!group) return res.status(404).json({ error: 'Target group not found' });

      // Update the student's group_id
      db.run(`UPDATE students SET group_id = ? WHERE id = ?`, [newGroupId, studentId], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        if (this.changes === 0) {
          return res.status(404).json({ error: 'Student not found or already in target group' });
        }
        res.json({ 
          success: true, 
          message: 'Student moved successfully',
          studentId: studentId,
          newGroupId: newGroupId
        });
      });
    });
  });
});



// CSV Import
app.post('/api/import-students-csv', (req, res) => {
  const { students } = req.body;
  if (!Array.isArray(students) || students.length === 0) {
    return res.status(400).json({ error: 'Students data is required' });
  }
  let successCount = 0;
  let errorCount = 0;
  const processStudent = (student, callback) => {
    db.get(`SELECT id FROM classes WHERE name = ?`, [student.class], (err, classRow) => {
      if (err) {
        errorCount++;
        return callback();
      }
      let classId;
      if (classRow) {
        classId = classRow.id;
      } else {
        const accessCode = `${student.class}2025`;
        db.run(`INSERT INTO classes (name, access_code) VALUES (?, ?)`, 
          [student.class, accessCode], 
          function(err) {
            if (err) {
              errorCount++;
              return callback();
            }
            classId = this.lastID;
            createGroupAndStudent();
          }
        );
        return;
      }
      createGroupAndStudent();
      function createGroupAndStudent() {
        db.get(`SELECT id FROM groups WHERE class_id = ? AND name = ?`, 
          [classId, student.group], 
          (err, groupRow) => {
            if (err) {
              errorCount++;
              return callback();
            }
            let groupId;
            if (groupRow) {
              groupId = groupRow.id;
            } else {
              db.run(`INSERT INTO groups (class_id, name) VALUES (?, ?)`, 
                [classId, student.group], 
                function(err) {
                  if (err) {
                    errorCount++;
                    return callback();
                  }
                  groupId = this.lastID;
                  createStudent();
                }
              );
              return;
            }
            createStudent();
            function createStudent() {
              db.run(`INSERT INTO students (group_id, name) VALUES (?, ?)`, 
                [groupId, student.name], 
                function(err) {
                  if (err) {
                    errorCount++;
                  } else {
                    successCount++;
                  }
                  callback();
                }
              );
            }
          }
        );
      }
    });
  };
  let processed = 0;
  const processNext = () => {
    if (processed >= students.length) {
      res.json({ 
        success: true, 
        message: `Imported ${successCount} students successfully`,
        successCount,
        errorCount
      });
      return;
    }
    processStudent(students[processed], () => {
      processed++;
      processNext();
    });
  };
  processNext();
});

// Create Admin (for setup)
app.get('/api/create-admin', (req, res) => {
  db.run(`DELETE FROM admins WHERE username = 'bism'`);
  db.run(`INSERT INTO admins (username, password) VALUES ('bism', 'mrc@123')`, function (err) {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ message: 'Admin created', id: this.lastID });
  });
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on http://localhost:${PORT}`);
});