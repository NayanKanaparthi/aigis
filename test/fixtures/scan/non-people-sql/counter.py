import sqlite3

conn = sqlite3.connect("clicks.db")
conn.execute("CREATE TABLE clicks (id INTEGER, count INTEGER)")


def total():
    return conn.execute("SELECT count FROM clicks").fetchone()
