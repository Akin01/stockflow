package main

import (
	"database/sql"
	"log"
	"net/http"
	"os"
	"time"

	_ "github.com/jackc/pgx/v5/stdlib"
	"stockflow/backend/internal/api"
)

func main() {
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		log.Fatal("DATABASE_URL is required")
	}

	db, err := sql.Open("pgx", url)
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()

	if err = db.Ping(); err != nil {
		log.Fatal(err)
	}

	server := &http.Server{Addr: ":8080", Handler: api.New(db), ReadHeaderTimeout: 5 * time.Second}
	log.Print("listening on :8080")
	log.Fatal(server.ListenAndServe())
}
